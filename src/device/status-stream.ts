import { fromBase64Url } from './encoding.ts'
import { canonical } from './session.ts'
import { STATUS_PROTOCOL } from '../protocols.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const bytes = (value: unknown) => encoder.encode(canonical(value))
const raw = (value: unknown, size: number) => {
  if (typeof value !== 'string') throw new Error('Invalid status key')
  const data = fromBase64Url(value)
  if (data.length !== size) throw new Error('Invalid status key size')
  return data
}

/** RAM-only status key. Each private session receives its own authentication key. */
export class StatusStream {
  private counter: number
  private used = 0
  private constructor(
    private epoch: string,
    after: number,
    private until: number,
    private key: CryptoKey,
    private mac: CryptoKey,
  ) {
    this.counter = after
  }
  static async install(body: Record<string, any>, now: number) {
    raw(body.epoch, 16)
    if (!Number.isInteger(body.after) || body.after < 0 || body.after >= 1 << 20 || !Number.isFinite(body.expires) || body.expires <= 0 || body.expires > 86400) throw new Error('Invalid status limits')
    const key = await crypto.subtle.importKey('raw', raw(body.key, 32) as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['decrypt'])
    const mac = await crypto.subtle.importKey('raw', raw(body.mac, 32) as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-384' }, false, ['sign'])
    return new StatusStream(body.epoch, body.after, now + body.expires * 1000, key, mac)
  }
  async receive(message: Record<string, any>, now: number) {
    if (message.v !== STATUS_PROTOCOL || message.type !== 'status' || message.epoch !== this.epoch || !Number.isInteger(message.n) || message.n <= this.counter || message.n >= 1 << 20 || now >= this.until) throw new Error('Replayed or expired status')
    const { tag, ...packet } = message
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', this.mac, encoder.encode(`asius-status-v1\n${canonical(packet)}`))).subarray(0, 32)
    const received = raw(tag, 32)
    let difference = 0
    for (let i = 0; i < 32; i++) difference |= expected[i] ^ received[i]
    if (difference) throw new Error('Invalid status authentication')
    const nonce = new Uint8Array(12)
    new DataView(nonce.buffer).setUint32(8, message.n)
    const header = { v: message.v, type: message.type, from: message.from, epoch: message.epoch, n: message.n }
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: bytes(header) }, this.key, fromBase64Url(message.ciphertext) as Uint8Array<ArrayBuffer>)
    if (message.n <= this.counter || this.used + plain.byteLength > 2 ** 30) throw new Error('Status key usage limit reached')
    const text = decoder.decode(plain)
    const body = JSON.parse(text)
    if (body.type !== 'event' || body.name !== 'liveState') throw new Error('Invalid shared status body')
    this.counter = message.n
    this.used += plain.byteLength
    return text
  }
}
