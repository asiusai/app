import { Capacitor, registerPlugin } from '@capacitor/core'
import type { AppClient } from './app-client.ts'
import { OPENPILOT_METHODS, type OpenpilotParams } from './openpilot-methods.ts'

type LocalWifi = {
  connect(options: { ssid: string; password: string; session: string }): Promise<{ address: string }>
  disconnect(options: { session: string }): Promise<void>
  routeAnswer(options: { session: string; sdp: string }): Promise<{ sdp: string }>
}
const wifi = registerPlugin<LocalWifi>('LocalVideoWifi')

export type LocalStreamRequest = Omit<OpenpilotParams<'startLocalStream'>, 'lease'>

/** The device hotspot needs the native Wi-Fi plugin and a session that works without internet. */
export const canUseLocalVideo = (client: AppClient, device: string) => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalVideoWifi') && client.transportConnected('bluetooth', device)

/** One hotspot lease, started only from the user's tap. Credentials exist only in memory until the view closes. */
export class LocalVideoConnection {
  private lease?: string
  private timer?: ReturnType<typeof setInterval>
  private closed = false
  private renewing = false
  private failure?: Error
  private joining?: Promise<void>

  constructor(
    private client: AppClient,
    private device: string,
    private nativeWifi: LocalWifi = wifi,
  ) {}

  /** Start the hotspot and join it once. Later stream attempts reuse the lease. */
  connect() {
    this.joining ??= this.join()
    return this.joining
  }

  private async join() {
    // A failed start ends this connection, so a retry starts a new one.
    const details = await this.client
      .callMethod(this.device, 'startLocalVideo', undefined, 45000)
      .then((result) => OPENPILOT_METHODS.startLocalVideo.result.parse(result))
      .catch(async (error: unknown) => {
        await this.release()
        throw error
      })
    this.lease = details.lease
    if (this.closed) {
      await this.release()
      throw new Error('Device Wi-Fi closed')
    }
    this.timer = setInterval(() => {
      if (this.renewing || this.closed) return
      this.renewing = true
      void this.client
        .callMethod(this.device, 'renewLocalVideo', { lease: this.lease })
        .catch(() => {
          this.failure = new Error('Device Wi-Fi connection lost. Reconnect Bluetooth and try again.')
          void this.release()
        })
        .finally(() => {
          this.renewing = false
        })
    }, 30000)
    try {
      await this.nativeWifi.connect({ ssid: details.ssid, password: details.password, session: details.lease })
      if (this.closed) throw new Error('Device Wi-Fi closed')
    } catch (error) {
      await this.release()
      throw error
    }
  }

  get released() {
    return this.closed
  }

  async startStream(request: LocalStreamRequest): Promise<RTCSessionDescriptionInit & { liveKeys?: string }> {
    if (this.failure) throw this.failure
    if (this.closed || !this.lease) throw new Error('Device Wi-Fi closed')
    const answer = OPENPILOT_METHODS.startLocalStream.result.parse(await this.client.callMethod(this.device, 'startLocalStream', { lease: this.lease, ...request }, 45000))
    if (this.closed || !this.lease) throw new Error('Device Wi-Fi closed')
    // The native plugin carries the stream over the device network; the app's internet stays on the phone's other network.
    const routed = await this.nativeWifi.routeAnswer({ session: this.lease, sdp: answer.sdp })
    return { type: 'answer', sdp: routed.sdp, liveKeys: answer.liveKeys }
  }

  async release() {
    this.closed = true
    clearInterval(this.timer)
    const lease = this.lease
    this.lease = undefined
    if (!lease) return
    await Promise.allSettled([this.nativeWifi.disconnect({ session: lease }), this.client.callMethod(this.device, 'stopLocalVideo', { lease })])
  }
}
