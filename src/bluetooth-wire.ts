import { base58ToBytes, bytesToBase58, fromBase64Url, toBase64Url } from './device/crypto'
import { BLE_MAX_MESSAGE_BYTES } from './bluetooth-framing'
import { BLUETOOTH_PROTOCOL, SESSION_PROTOCOL } from './protocols.ts'

// Compact Bluetooth representation of the authenticated v7 envelope.
// Signatures and AEAD still authenticate the complete, unchanged session object.
const MAGIC = 0xa7
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const types = ['hello', 'welcome', 'data'] as const
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid Bluetooth packet')
}

export const encodeBleMessage = (text: string): Uint8Array => {
  const outer = JSON.parse(text)
  if (outer.type === 'hello' && outer.v === BLUETOOTH_PROTOCOL) return encoder.encode(text)
  check(outer.type === 'peer' && typeof outer.payload === 'string')
  const value = JSON.parse(outer.payload)
  const kind = types.indexOf(value.type)
  check(kind >= 0 && value.v === SESSION_PROTOCOL && value.transport === 'bluetooth' && value.from === outer.from && value.to === outer.to)
  const parts = [new Uint8Array([MAGIC, kind + 1]), base58ToBytes(value.from), base58ToBytes(value.to)]
  const add = (field: string, size?: number) => {
    check(typeof value[field] === 'string')
    const bytes = fromBase64Url(value[field])
    check(size === undefined ? bytes.length >= 16 : bytes.length === size)
    parts.push(bytes)
  }
  if (kind === 2) {
    add('sid', 48)
    check(Number.isInteger(value.n) && value.n > 0 && value.n < 2 ** 20)
    const counter = new Uint8Array(4)
    new DataView(counter.buffer).setUint32(0, value.n)
    parts.push(counter)
    add('ciphertext')
  } else {
    add('nonce', 32)
    add('kem', kind === 0 ? 1216 : 1120)
    add('key', 1952)
    if (kind === 1) add('hello', 48)
    add('sig', 3309)
  }
  const size = parts.reduce((sum, part) => sum + part.length, 0)
  check(size <= BLE_MAX_MESSAGE_BYTES)
  const packet = new Uint8Array(size)
  let offset = 0
  for (const part of parts) { packet.set(part, offset); offset += part.length }
  return packet
}

export const decodeBleMessage = (packet: Uint8Array): string => {
  check(packet.length > 0 && packet.length <= BLE_MAX_MESSAGE_BYTES)
  if (packet[0] !== MAGIC) {
    const text = decoder.decode(packet)
    const value = JSON.parse(text)
    check(value.type === 'hello' && value.v === BLUETOOTH_PROTOCOL)
    return text
  }
  const kind = packet[1] - 1
  check(kind >= 0 && kind < types.length)
  let offset = 2
  const take = (size: number) => {
    check(offset + size <= packet.length)
    const result = packet.slice(offset, offset + size)
    offset += size
    return result
  }
  const from = bytesToBase58(take(32)), to = bytesToBase58(take(32))
  const value: Record<string, string | number> = { v: SESSION_PROTOCOL, type: types[kind], from, to, transport: 'bluetooth' }
  const read = (field: string, size: number) => { value[field] = toBase64Url(take(size)) }
  if (kind === 2) {
    read('sid', 48)
    value.n = new DataView(take(4).buffer).getUint32(0)
    check(value.n > 0 && value.n < 2 ** 20 && packet.length - offset >= 16)
    read('ciphertext', packet.length - offset)
  } else {
    read('nonce', 32)
    read('kem', kind === 0 ? 1216 : 1120)
    read('key', 1952)
    if (kind === 1) read('hello', 48)
    read('sig', 3309)
  }
  check(offset === packet.length)
  return JSON.stringify({ type: 'peer', from, to, payload: JSON.stringify(value) })
}
