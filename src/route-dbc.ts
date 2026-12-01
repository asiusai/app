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

function rawValue(signal: DbcSignal, bytes: number[]) {
  let value = 0n
  let position = signal.start
  for (let index = 0; index < signal.size; index++) {
    if (position < 0 || position >= bytes.length * 8) return undefined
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

export function decodeSignals(message: DbcMessage, hex: string) {
  if (message.unsupported || hex.length !== message.size * 2) return []
  const bytes = (hex.match(/../g) ?? []).map((byte) => parseInt(byte, 16))
  const mux = message.signals.find((signal) => signal.mux === 'M')
  const selector = mux ? rawValue(mux, bytes) : undefined
  return message.signals.flatMap((signal) => {
    if (typeof signal.mux === 'number' && selector !== BigInt(signal.mux)) return []
    const raw = rawValue(signal, bytes)
    if (raw === undefined) return []
    const number = Number(raw) * signal.factor + signal.offset
    const value = signal.values?.[String(raw)] ?? (signal.factor === 1 && signal.offset === 0 ? String(raw) : number.toFixed(Math.max(decimalPlaces(signal.factor), decimalPlaces(signal.offset))))
    return [{ name: signal.name, value, unit: signal.unit }]
  })
}

function decimalPlaces(value: number) {
  const [coefficient, exponent = '0'] = String(value).toLowerCase().split('e')
  return Math.min(20, Math.max(0, (coefficient!.split('.')[1]?.length ?? 0) - Number(exponent)))
}
