import { Message, parseJSON } from './helpers.ts'
import { SecureSession, type Identity } from './session.ts'

export type PeerEnvelope = { type: 'peer'; from: string; to: string; payload: string }

export abstract class TransportClient {
  onmessage?: (message: string, from: string) => void
  onactivity?: (peer: string) => void
  onerror?: (error: string) => void
  readonly session: SecureSession
  private waiting = new Map<string, { promise: Promise<void>; resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private sending = Promise.resolve()
  private receiving = Promise.resolve()
  private generation = 0
  private revisions = new Map<string, number>()

  protected constructor(
    readonly identity: Identity,
    transport: 'web' | 'bluetooth',
  ) {
    this.session = new SecureSession(identity, transport)
  }
  get publicKey() {
    return this.identity.publicKey
  }
  protected abstract sendRaw(message: string): Promise<boolean>
  protected sendEnvelope(envelope: PeerEnvelope): Promise<boolean> {
    return this.sendRaw(JSON.stringify(envelope))
  }
  abstract close(): void | Promise<void>

  protected delivered(text: string, peer: string): void | Promise<void> {
    this.onactivity?.(peer)
    this.onmessage?.(text, peer)
  }

  protected forgetPeer(peer: string) {
    this.revisions.set(peer, (this.revisions.get(peer) ?? 0) + 1)
    this.session.forget(peer)
    const pending = this.waiting.get(peer)
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Connection closed'))
      this.waiting.delete(peer)
    }
  }

  protected resetSession() {
    this.generation++
    this.revisions.clear()
    this.session.clear()
    for (const pending of this.waiting.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Connection closed'))
    }
    this.waiting.clear()
  }

  private sendWire(wire: Record<string, unknown>) {
    return this.sendEnvelope({ type: 'peer', from: this.publicKey, to: String(wire.to), payload: JSON.stringify(wire) })
  }

  /** Open the authenticated session with `to`. sendText also does this. */
  async establish(to: string) {
    if (this.session.ready(to)) return
    const existing = this.waiting.get(to)
    if (existing) return existing.promise
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((yes, no) => {
      resolve = yes
      reject = no
    })
    void promise.catch(() => {})
    const timer = setTimeout(() => reject(new Error('Secure session timed out')), 15000)
    const pending = { promise, resolve, reject, timer }
    this.waiting.set(to, pending)
    const generation = this.generation
    try {
      const hello = await this.session.begin(to)
      if (generation !== this.generation || !(await this.sendWire(hello))) throw new Error('Could not start secure session')
      await promise
    } finally {
      clearTimeout(timer)
      if (this.waiting.get(to) === pending) this.waiting.delete(to)
    }
  }

  sendText = async (to: string, text: string) => {
    const generation = this.generation
    const revision = this.revisions.get(to)
    await this.establish(to)
    // Serialize encryption and transport writes, not only counter allocation.
    const send = this.sending
      .catch(() => {})
      .then(async () => {
        if (generation !== this.generation || revision !== this.revisions.get(to)) return false
        const wire = await this.session.encrypt(to, text)
        if (generation !== this.generation || revision !== this.revisions.get(to)) return false
        return this.sendWire(wire)
      })
    this.sending = send.then(
      () => {},
      () => {},
    )
    return send
  }

  protected receive = (data: string, preParsed?: Record<string, unknown>) => {
    const generation = this.generation
    const parsed = preParsed ?? parseJSON(data)
    const sender = typeof parsed?.from === 'string' ? parsed.from : undefined
    const revision = sender ? this.revisions.get(sender) : undefined
    const delivery = this.receiving
      .catch(() => {})
      .then(async () => {
        if (generation !== this.generation || (sender !== undefined && revision !== this.revisions.get(sender))) return
        const message = Message.parse(parsed)
        if (message.type === 'error') return this.onerror?.(message.error)
        const wire = parseJSON(message.payload)
        if (!wire || wire.from !== message.from || (wire.type !== 'status' && wire.to !== this.publicKey) || message.to !== this.publicKey) throw new Error('Invalid session envelope')
        const result = await this.session.receive(wire)
        if (generation !== this.generation || (sender !== undefined && revision !== this.revisions.get(sender))) return
        if (result.reply) await this.sendWire(result.reply)
        if (result.ready) this.waiting.get(result.peer)?.resolve()
        if (result.text !== undefined) {
          await this.delivered(result.text, result.peer)
        }
      })
    this.receiving = delivery.catch(() => {
      this.onerror?.('Message verification failed')
    })
    return this.receiving
  }
}
