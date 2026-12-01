import type { AppClient } from './app-client.ts'

export type Lighting = { led: { color: string; brightness: number } | null; irMa: number | null }
export const automaticLighting: Lighting = { led: null, irMa: null }

// Coalesce slider changes and serialize writes, including the final release.
export class LiveLighting {
  private readonly lease = crypto.randomUUID().replaceAll('-', '')
  private desired: Lighting = automaticLighting
  private pending = false
  private running = false
  private closed = false
  private debounce?: ReturnType<typeof setTimeout>
  private heartbeat: ReturnType<typeof setInterval>

  constructor(
    private client: Pick<AppClient, 'callMethod'>,
    private device: string,
    private onError: (message: string) => void,
  ) {
    this.heartbeat = setInterval(() => {
      if (this.desired.led !== null || this.desired.irMa !== null) {
        this.pending = true
        void this.flush()
      }
    }, 1000)
  }

  set(value: Lighting) {
    if (this.closed) return
    if (JSON.stringify(value) === JSON.stringify(this.desired)) return
    this.desired = value
    this.pending = true
    clearTimeout(this.debounce)
    this.debounce = setTimeout(() => void this.flush(), 100)
  }

  private async flush() {
    if (this.running || !this.pending) return
    this.pending = false
    this.running = true
    try {
      await this.client.callMethod(this.device, 'setLiveLighting', { lease: this.lease, ...this.desired }, 2500)
    } catch (error) {
      if (!this.closed) {
        this.desired = automaticLighting
        this.pending = false
        this.onError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      this.running = false
      if (this.pending) void this.flush()
    }
  }

  close() {
    clearInterval(this.heartbeat)
    clearTimeout(this.debounce)
    this.closed = true
    this.desired = automaticLighting
    this.pending = true
    void this.flush()
  }
}
