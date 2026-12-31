import { base58ToBytes, fromBase64Url, toBase64Url, verifyMLDSA65 } from './crypto.ts'
import { identityFromPublic, ml_dsa65, xwing, KEM_PUBLIC_BYTES, KEM_CIPHERTEXT_BYTES, signingKeyFromRoot } from './pqc.ts'
import { StatusStream } from './status-stream.ts'
import { SESSION_PROTOCOL } from '../protocols.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
export const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  return JSON.stringify(value)
}
const bytes = (value: unknown) => encoder.encode(canonical(value))
const buffer = (value: Uint8Array): ArrayBuffer =>
  value.byteOffset === 0 && value.byteLength === value.buffer.byteLength && value.buffer instanceof ArrayBuffer
    ? value.buffer
    : (value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer)
const digest = async (value: unknown) => new Uint8Array(await crypto.subtle.digest('SHA-384', buffer(bytes(value))))
const unsigned = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sig'))
export type Identity = { publicKey: string; signingPublicKey: string; signingKey: Uint8Array }
export const createIdentity = async (root?: Uint8Array): Promise<Identity> => {
  const seed = root ?? crypto.getRandomValues(new Uint8Array(64))
  try {
    const key = signingKeyFromRoot(seed)
    return { publicKey: identityFromPublic(key.publicKey), signingPublicKey: toBase64Url(key.publicKey), signingKey: key.secretKey }
  } finally { if (!root) seed.fill(0) }
}
export const signIdentity = async (identity: Identity, data: Uint8Array) => ml_dsa65.sign(data, identity.signingKey)
export const signIdentityToken = async (identity: Identity, data: object, lifetime: number) => {
  const now = Math.floor(Date.now() / 1000)
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: 'ML-DSA-65', typ: 'JWT', key: identity.signingPublicKey })))
  const payload = toBase64Url(encoder.encode(JSON.stringify({ ...data, iat: now, nbf: now, exp: now + lifetime })))
  const input = `${header}.${payload}`
  return `${input}.${toBase64Url(await signIdentity(identity, encoder.encode(input)))}`
}
/** Invitation freshness belongs to the issuer's monotonic, single-use RAM entry. */
export async function verifyPairingInvitation(token: string, issuer: string) {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return undefined
    const header = JSON.parse(decoder.decode(fromBase64Url(parts[0])))
    if (header.alg !== 'ML-DSA-65' || typeof header.key !== 'string') return undefined
    const claims = JSON.parse(decoder.decode(fromBase64Url(parts[1])))
    if (claims.type !== 'pair' || claims.to !== issuer || typeof claims.jti !== 'string' || claims.jti.length < 32 || claims.jti.length > 128) return undefined
    return (await verifyMLDSA65(fromBase64Url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`), issuer, header.key)) ? claims : undefined
  } catch {
    return undefined
  }
}
type Wire = Record<string, unknown> & { v: number; type: string; from: string; to: string; transport: string }
export const dataHeader = (message: Record<string, unknown>) => Object.fromEntries(['v', 'type', 'from', 'to', 'transport', 'sid', 'n'].map((key) => [key, message[key]]))
function messageNonce(counter: unknown) {
  if (typeof counter !== 'number' || !Number.isInteger(counter) || counter < 1 || counter >= (1 << 20)) throw new Error('Invalid message counter')
  const nonce = new Uint8Array(12)
  new DataView(nonce.buffer).setUint32(8, counter)
  return nonce
}
/** One AES-GCM envelope for private calls and signed shared status. Callers validate audience and replay state. */
export async function encryptData(key: CryptoKey, header: Wire, text: string | Uint8Array): Promise<Wire> {
  const payload = typeof text === 'string' ? encoder.encode(text) : text
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: messageNonce(header.n), additionalData: buffer(bytes(dataHeader(header))) }, key, payload as Uint8Array<ArrayBuffer>)
  return { ...header, ciphertext: toBase64Url(new Uint8Array(ciphertext)) }
}
async function decryptDataBytes(key: CryptoKey, message: Record<string, unknown>): Promise<ArrayBuffer> {
  if (message.v !== SESSION_PROTOCOL || message.type !== 'data') throw new Error('Invalid encrypted message')
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: messageNonce(message.n), additionalData: buffer(bytes(dataHeader(message))) }, key, buffer(fromBase64Url(String(message.ciphertext))))
}
export async function decryptData(key: CryptoKey, message: Record<string, unknown>): Promise<string> {
  return decoder.decode(await decryptDataBytes(key, message))
}
type Pending = { hello: Wire; key: Uint8Array; created: number }
type Channel = { sid: string; peer: string; send: CryptoKey; receive: CryptoKey; tx: number; rx: number; created: number; started: number; bytesUsed: number; status?: StatusStream }

/** Authenticated ephemeral X-Wing sessions. Persistent ML-DSA keys sign handshakes. */
export class SecureSession {
  private pending = new Map<string, Pending>()
  private active = new Map<string, Channel>()
  private candidates = new Map<string, Channel>()
  private generation = 0
  private revisions = new Map<string, number>()
  constructor(
    readonly identity: Identity,
    readonly transport: 'web' | 'bluetooth',
    private readonly now = () => performance.now(),
  ) {}
  clear() {
    this.generation++
    for (const pending of this.pending.values()) pending.key.fill(0)
    this.pending.clear()
    this.active.clear()
    this.candidates.clear()
    this.revisions.clear()
  }
  ready(peer: string) {
    const channel = this.active.get(peer)
    return !!channel && this.usable(channel)
  }
  /** The id of the active session with `peer`. Both sides derive it from the signed handshake. */
  sessionId(peer: string) {
    return this.active.get(peer)?.sid
  }
  private usable(channel: Channel, extra = 0) {
    return this.now() - channel.started < 86_400_000 && Math.max(channel.tx, channel.rx) < (1 << 20) - 1 && channel.bytesUsed + extra <= 2 ** 30
  }
  forget(peer: string) {
    this.revisions.set(peer, (this.revisions.get(peer) ?? 0) + 1)
    this.active.delete(peer)
    this.pending.get(peer)?.key.fill(0)
    this.pending.delete(peer)
    for (const [id, channel] of this.candidates) if (channel.peer === peer) this.candidates.delete(id)
  }
  private prune() {
    for (const [peer, value] of this.pending) if (this.now() - value.created > 15000) { value.key.fill(0); this.pending.delete(peer) }
    for (const [sid, value] of this.candidates) if (this.now() - value.created > 15000) this.candidates.delete(sid)
  }
  private activate(channel: Channel) {
    if (!this.active.has(channel.peer) && this.active.size >= 128) {
      const oldest = [...this.active.values()].reduce((a, b) => (a.created <= b.created ? a : b))
      this.active.delete(oldest.peer)
    }
    channel.created = this.now()
    this.active.set(channel.peer, channel)
  }
  private async ephemeral() {
    const key = xwing.keygen()
    return { key: key.secretKey, kem: toBase64Url(key.publicKey) }
  }
  private async signed(value: Wire): Promise<Wire> {
    const unsigned = { ...value, key: this.identity.signingPublicKey }
    return { ...unsigned, sig: toBase64Url(await signIdentity(this.identity, encoder.encode(`asius-session-xwing-v1\n${canonical(unsigned)}`))) }
  }
  async begin(peer: string): Promise<Wire> {
    const generation = this.generation
    const revision = this.revisions.get(peer)
    base58ToBytes(peer)
    this.prune()
    if (this.pending.size >= 32) throw new Error('Too many pending sessions')
    const { key, kem } = await this.ephemeral()
    const hello = await this.signed({ v: SESSION_PROTOCOL, type: 'hello', from: this.identity.publicKey, to: peer, transport: this.transport, nonce: toBase64Url(crypto.getRandomValues(new Uint8Array(32))), kem })
    if (generation !== this.generation || revision !== this.revisions.get(peer)) { key.fill(0); throw new Error('Connection closed') }
    this.pending.get(peer)?.key.fill(0)
    this.pending.set(peer, { hello, key, created: this.now() })
    return hello
  }
  private async derive(hello: Wire, welcome: Wire, secret: Uint8Array, initiator: boolean): Promise<Channel> {
    const salt = await digest([unsigned(hello), unsigned(welcome)])
    const material = await crypto.subtle.importKey('raw', buffer(secret), 'HKDF', false, ['deriveKey'])
    secret.fill(0)
    const derive = (direction: string) =>
      crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-384', salt: buffer(salt), info: encoder.encode(`asius-session-xwing-v1:${direction}`) }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const [forward, reverse] = await Promise.all([derive('initiator'), derive('responder')])
    return { sid: toBase64Url(salt), peer: initiator ? welcome.from : hello.from, send: initiator ? forward : reverse, receive: initiator ? reverse : forward, tx: 0, rx: 0, created: this.now(), started: this.now(), bytesUsed: 0 }
  }
  async encrypt(peer: string, text: string): Promise<Wire> {
    const channel = this.active.get(peer)
    const encoded = encoder.encode(text)
    if (!channel || !this.usable(channel, encoded.byteLength)) throw new Error('Session is not ready or its key usage limit was reached')
    channel.bytesUsed += encoded.byteLength
    channel.created = this.now()
    const n = ++channel.tx // Reserve synchronously before WebCrypto yields.
    const header: Wire = { v: SESSION_PROTOCOL, type: 'data', from: this.identity.publicKey, to: peer, transport: this.transport, sid: channel.sid, n }
    return encryptData(channel.send, header, encoded)
  }
  async receive(input: unknown): Promise<{ peer: string; reply?: Wire; ready?: boolean; text?: string }> {
    const generation = this.generation
    let peer: string
    let revision: number | undefined
    const stillConnected = () => {
      if (generation !== this.generation || revision !== this.revisions.get(peer)) throw new Error('Connection closed')
    }
    this.prune()
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid session message')
    const message = input as Wire
    if (message.type === 'status') {
      peer = message.from
      revision = this.revisions.get(peer)
      const channel = this.active.get(peer)
      if (this.transport !== 'web' || !channel?.status || !this.usable(channel)) throw new Error('Status session is not ready')
      const text = await channel.status.receive(message, this.now())
      stillConnected()
      if (this.active.get(peer) !== channel) throw new Error('Status session changed')
      return { peer, text, ready: true }
    }
    if (message.v !== SESSION_PROTOCOL || message.to !== this.identity.publicKey || message.transport !== this.transport || message.from === message.to) throw new Error('Invalid session context')
    base58ToBytes(message.from)
    peer = message.from
    revision = this.revisions.get(peer)
    if (message.type === 'data') {
      const channel = this.active.get(peer)?.sid === message.sid ? this.active.get(peer)! : this.candidates.get(String(message.sid))
      if (!channel || !this.usable(channel) || channel.peer !== peer || !Number.isInteger(message.n) || Number(message.n) <= channel.rx) throw new Error('Replayed or unknown session')
      const plaintext = await decryptDataBytes(channel.receive, message)
      const text = decoder.decode(plaintext)
      stillConnected()
      // receive() must be serialized by the transport; recheck for concurrent callers.
      if (Number(message.n) <= channel.rx) throw new Error('Replayed session counter')
      if (!this.usable(channel, plaintext.byteLength)) throw new Error('Session key usage limit reached')
      channel.bytesUsed += plaintext.byteLength
      channel.rx = Number(message.n)
      this.activate(channel)
      for (const [sid, candidate] of this.candidates) if (candidate.peer === peer) this.candidates.delete(sid)
      let body: Record<string, any> | undefined
      try { body = JSON.parse(text) } catch { /* Private messages can contain non-JSON text. */ }
      if (body?.type === 'status-key') {
        if (this.transport !== 'web') throw new Error('Status keys require relay')
        const status = await StatusStream.install(body, this.now())
        stillConnected()
        if (this.active.get(peer) !== channel) throw new Error('Status session changed')
        channel.status = status
        return { peer, ready: true, ...(body.baseline ? { text: JSON.stringify({ type: 'event', name: 'liveState', payload: body.baseline }) } : {}) }
      }
      return { peer, text, ready: true }
    }
    if (
      !['hello', 'welcome'].includes(message.type) ||
      typeof message.sig !== 'string' ||
      typeof message.nonce !== 'string' ||
      fromBase64Url(message.nonce).length !== 32 ||
      typeof message.key !== 'string' || fromBase64Url(message.key).length !== 1952 ||
      typeof message.kem !== 'string' ||
      fromBase64Url(message.kem).length !== (message.type === 'hello' ? KEM_PUBLIC_BYTES : KEM_CIPHERTEXT_BYTES)
    )
      throw new Error('Invalid handshake')
    if (!(await verifyMLDSA65(fromBase64Url(message.sig), encoder.encode(`asius-session-xwing-v1\n${canonical(unsigned(message))}`), peer, message.key))) throw new Error('Invalid handshake signature')
    if (message.type === 'hello') {
      if (this.candidates.size >= 32) throw new Error('Too many pending sessions')
      const { cipherText, sharedSecret } = xwing.encapsulate(fromBase64Url(message.kem))
      const welcome = await this.signed({
        v: SESSION_PROTOCOL,
        type: 'welcome',
        from: this.identity.publicKey,
        to: peer,
        transport: this.transport,
        hello: toBase64Url(await digest(unsigned(message))),
        nonce: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
        kem: toBase64Url(cipherText),
      })
      const channel = await this.derive(message, welcome, sharedSecret, false)
      stillConnected()
      this.candidates.set(channel.sid, channel)
      return { peer, reply: welcome }
    }
    const pending = this.pending.get(peer)
    if (!pending || message.hello !== toBase64Url(await digest(unsigned(pending.hello)))) throw new Error('Unsolicited handshake response')
    const secret = xwing.decapsulate(fromBase64Url(message.kem), pending.key)
    const channel = await this.derive(pending.hello, message, secret, true)
    stillConnected()
    this.pending.delete(peer)
    pending.key.fill(0)
    this.activate(channel)
    return { peer, ready: true }
  }
}
