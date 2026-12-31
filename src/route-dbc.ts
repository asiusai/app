export type DbcSignal = { name: string; start: number; size: number; little: boolean; signed: boolean; factor: number; offset: number; unit: string; mux?: 'M' | number; values?: Record<string, string> }
export type DbcMessage = { name: string; node?: string; size: number; signals: DbcSignal[]; unsupported?: boolean }
export type RouteDbc = { name: string; messages: Map<number, DbcMessage> }

export function parseDbc(name: string, text: string): RouteDbc {
  const messages = new Map<number, DbcMessage>()
  let current: DbcMessage | undefined
  for (const line of text.split('\n')) {
    const message = line.match(/^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+(\w+)/)
    if (message) {
      current = { name: message[2]!, node: message[4] === 'Vector__XXX' ? undefined : message[4], size: Number(message[3]), signals: [] }
      // DBC marks extended identifiers with the high bit.
      messages.set(Number(message[1]) & 0x1fffffff, current)
      continue
    }
    const signal = line.match(/^\s*SG_\s+(\w+)(?:\s+(M|m\d+))?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s+\(([^,]+),([^)]+)\)\s+\[[^\]]*\]\s+"([^"]*)"/)
    if (signal && current) {
      const [, name, mux, start, size, order, sign, factor, offset, unit] = signal
      if (Number(size) < 1 || Number(size) > 64 || !Number.isFinite(Number(factor)) || !Number.isFinite(Number(offset))) {
        current.unsupported = true
        continue
      }
      current.signals.push({
        name: name!,
        start: Number(start),
        size: Number(size),
        little: order === '1',
        signed: sign === '-',
        factor: Number(factor),
        offset: Number(offset),
        unit: unit!,
        mux: mux === 'M' ? 'M' : mux ? Number(mux.slice(1)) : undefined,
      })
    } else if (/^\s*SG_\s/.test(line) && current) current.unsupported = true
    const values = line.match(/^VAL_\s+(\d+)\s+(\w+)\s+(.+);/)
    if (values) {
      const field = messages.get(Number(values[1]) & 0x1fffffff)?.signals.find((signal) => signal.name === values[2])
      if (field) field.values = Object.fromEntries([...values[3]!.matchAll(/(-?\d+)\s+"([^"]*)"/g)].map((value) => [value[1]!, value[2]!]))
    }
    // Do not silently interpret extended multiplexing or IEEE float as integers.
    const unsupported = line.match(/^(?:SG_MUL_VAL_|SIG_VALTYPE_)\s+(\d+)\s/)
    if (unsupported) {
      const message = messages.get(Number(unsupported[1]) & 0x1fffffff)
      if (message) message.unsupported = true
    }
  }
  return { name, messages }
}

const hexNibble = (code: number) => (code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1)

export function decodeHexBytes(hex: string, out?: Uint8Array): Uint8Array {
  const len = hex.length >> 1
  const bytes = out && out.length >= len ? out.subarray(0, len) : new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    const hi = hexNibble(hex.charCodeAt(i * 2))
    const lo = hexNibble(hex.charCodeAt(i * 2 + 1))
    bytes[i] = hi >= 0 && lo >= 0 ? (hi << 4) | lo : parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function rawValue(signal: DbcSignal, bytes: Uint8Array): number | bigint | undefined {
  const maxBit = bytes.length * 8
  let position = signal.start
  if (signal.size <= 32) {
    let value = 0
    for (let index = 0; index < signal.size; index++) {
      if (position < 0 || position >= maxBit) return undefined
      const bit = (bytes[position >> 3]! >> (position & 7)) & 1
      if (signal.little) {
        value = (value | (bit << index)) >>> 0
        position++
      } else {
        value = ((value << 1) | bit) >>> 0
        position = (position & 7) === 0 ? position + 15 : position - 1
      }
    }
    if (signal.signed) {
      if (signal.size === 32) return value | 0
      const signBit = 1 << (signal.size - 1)
      if (value & signBit) value -= signBit * 2
    }
    return value
  }
  let value = 0n
  for (let index = 0; index < signal.size; index++) {
    if (position < 0 || position >= maxBit) return undefined
    const bit = BigInt((bytes[position >> 3]! >> (position & 7)) & 1)
    if (signal.little) {
      value |= bit << BigInt(index)
      position++
    } else {
      value = (value << 1n) | bit
      position = (position & 7) === 0 ? position + 15 : position - 1
    }
  }
  if (signal.signed && value & (1n << BigInt(signal.size - 1))) value -= 1n << BigInt(signal.size)
  return value
}

const signalPlacesCache = new WeakMap<DbcSignal, number>()
const signalPlaces = (signal: DbcSignal) => {
  let places = signalPlacesCache.get(signal)
  if (places === undefined) {
    places = Math.max(decimalPlaces(signal.factor), decimalPlaces(signal.offset))
    signalPlacesCache.set(signal, places)
  }
  return places
}

const messageMuxCache = new WeakMap<DbcMessage, DbcSignal | null>()
const messageMux = (message: DbcMessage) => {
  let mux = messageMuxCache.get(message)
  if (mux === undefined) {
    mux = message.signals.find((signal) => signal.mux === 'M') ?? null
    messageMuxCache.set(message, mux)
  }
  return mux
}

const decodeScratch = new Uint8Array(64)

export function decodeSignals(message: DbcMessage, hex: string) {
  if (message.unsupported || hex.length !== message.size * 2) return []
  const bytes = decodeHexBytes(hex, message.size <= decodeScratch.length ? decodeScratch : undefined)
  const mux = messageMux(message)
  const selector = mux ? rawValue(mux, bytes) : undefined
  const out: { name: string; value: string; unit: string }[] = []
  const signals = message.signals
  for (let i = 0; i < signals.length; i++) {
    const signal = signals[i]!
    if (typeof signal.mux === 'number') {
      if (typeof selector === 'bigint' ? selector !== BigInt(signal.mux) : selector !== signal.mux) continue
    }
    const raw = rawValue(signal, bytes)
    if (raw === undefined) continue
    const rawStr = String(raw)
    const value = signal.values?.[rawStr] ?? (signal.factor === 1 && signal.offset === 0 ? rawStr : (Number(raw) * signal.factor + signal.offset).toFixed(signalPlaces(signal)))
    out.push({ name: signal.name, value, unit: signal.unit })
  }
  return out
}

function decimalPlaces(value: number) {
  const [coefficient, exponent = '0'] = String(value).toLowerCase().split('e')
  return Math.min(20, Math.max(0, (coefficient!.split('.')[1]?.length ?? 0) - Number(exponent)))
}
