// Pure encoding helpers. Keep post-quantum code out of this module, so light bundles can use it.
import { fromBase64, toBase64 } from '../base64'

const IDENTITY_BYTES = 32
const IDENTITY_LENGTH = 44
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58 = new Map([...BASE58_ALPHABET].map((char, index) => [char, index]))

const textDecoder = new TextDecoder()

export const toBase64Url = (data: Uint8Array | string) => toBase64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

export const fromBase64Url = (data: string) => {
  const base64 = data
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(data.length / 4) * 4, '=')
  return fromBase64(base64)
}

export const bytesToBase58 = (bytes: Uint8Array) => {
  if (bytes.length !== IDENTITY_BYTES) throw new Error(`Expected ${IDENTITY_BYTES} identity bytes`)

  let value = 0n
  for (const byte of bytes) value = (value << 8n) + BigInt(byte)

  let encoded = ''
  while (value > 0n) {
    encoded = BASE58_ALPHABET[Number(value % 58n)] + encoded
    value /= 58n
  }

  return (encoded || BASE58_ALPHABET[0]).padStart(IDENTITY_LENGTH, BASE58_ALPHABET[0])
}

export const base58ToBytes = (base58: string) => {
  if (base58.length !== IDENTITY_LENGTH) throw new Error(`Expected ${IDENTITY_LENGTH} char Base58 identity`)

  let value = 0n
  for (const char of base58) {
    const digit = BASE58.get(char)
    if (digit === undefined) throw new Error(`Invalid base58 character: ${char}`)
    value = value * 58n + BigInt(digit)
  }

  if (value >= 1n << BigInt(IDENTITY_BYTES * 8)) throw new Error('Invalid base58 value for byte length')

  const bytes = new Uint8Array(IDENTITY_BYTES)
  for (let i = bytes.length - 1; i >= 0; i--) {
    bytes[i] = Number(value & 255n)
    value >>= 8n
  }

  return bytes
}

export const decodeJWT = (token: string) => {
  try {
    const parts = token.split('.')
    const [_, payload] = parts

    return JSON.parse(textDecoder.decode(fromBase64Url(payload)))
  } catch {
    return undefined
  }
}

export const parseJSON = (json: string) => {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}
