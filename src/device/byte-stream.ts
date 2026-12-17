import { toBase64 } from '../base64.ts'

/**
 * Flow control of a device byte stream (VamOS docs/vamosd.md, "Byte streams"): the app terminal and remote SSH.
 * Each message is a device event payload { action, sessionId, ... }. A sender keeps at most `window` bytes
 * unacknowledged. The receiver sends { action: 'ack', bytes } when it consumed data.
 */
export type StreamLimits = { chunk: number; window: number }

// vamosd stream.py: TERMINAL and SSH.
export const TERMINAL_STREAM: StreamLimits = { chunk: 4 * 1024, window: 64 * 1024 }
export const SSH_STREAM: StreamLimits = { chunk: 32 * 1024, window: 384 * 1024 }

const ACK_DELAY_MS = 20

export class ByteStream {
  private inFlight = 0
  private toAck = 0
  private ackTimer?: ReturnType<typeof setTimeout>
  private waiters: (() => void)[] = []
  private closed = false

  constructor(
    readonly sessionId: string,
    private readonly limits: StreamLimits,
    private readonly send: (payload: Record<string, unknown>) => Promise<void>,
    /** Waits before a chunk leaves, for transports with a byte rate limit. */
    private readonly pace?: (bytes: number) => Promise<void>,
  ) {}

  /** Send bytes in chunks. Waits while the window is full. */
  async write(data: Uint8Array) {
    for (let offset = 0; offset < data.length; offset += this.limits.chunk) {
      const chunk = data.subarray(offset, offset + this.limits.chunk)
      while (!this.closed && this.inFlight + chunk.length > this.limits.window) await new Promise<void>((resolve) => this.waiters.push(resolve))
      if (this.closed) throw new Error('The stream is closed')
      await this.pace?.(chunk.length)
      this.inFlight += chunk.length
      await this.send({ action: 'data', sessionId: this.sessionId, data: toBase64(chunk) })
    }
  }

  /** The device acknowledged bytes. False for an invalid acknowledgement. */
  acknowledged(bytes: unknown) {
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.inFlight) return false
    this.inFlight -= bytes
    this.wake()
    return true
  }

  /** This side consumed received bytes. Acknowledgements leave together. */
  consumed(bytes: number) {
    if (this.closed) return
    this.toAck += bytes
    if (this.toAck >= this.limits.window / 4) this.flush()
    else this.ackTimer ??= setTimeout(() => this.flush(), ACK_DELAY_MS)
  }

  close() {
    this.closed = true
    clearTimeout(this.ackTimer)
    this.ackTimer = undefined
    this.wake()
  }

  private flush() {
    clearTimeout(this.ackTimer)
    this.ackTimer = undefined
    const bytes = this.toAck
    this.toAck = 0
    if (bytes && !this.closed) void this.send({ action: 'ack', sessionId: this.sessionId, bytes }).catch(() => {})
  }

  private wake() {
    for (const resolve of this.waiters.splice(0)) resolve()
  }
}
