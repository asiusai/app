import type { AppClient } from './app-client.ts'
import type { LocalVideoConnection } from './local-video.ts'
import { getIceServers } from './turn.ts'
import { stripMdnsCandidates, waitForIceGathering } from './webrtc.ts'

const textDecoder = new TextDecoder()

// Cabana observes CAN. It never requests media tracks or publishes vehicle messages.
export class CabanaConnection {
  private peer?: RTCPeerConnection
  private channel?: RTCDataChannel
  private closed = false
  private connectTimer?: ReturnType<typeof setTimeout>
  constructor(
    private readonly app: AppClient,
    private readonly device: string,
    private readonly onPacket: (packet: unknown) => void,
    private readonly onError: (error: Error) => void,
    private readonly loadIceServers = () => getIceServers(app, device),
    private readonly onOpen = () => {},
    private readonly onFingerprint?: (fingerprint: string) => void,
    private readonly local?: LocalVideoConnection,
    private readonly onStatus?: (message: string) => void,
  ) {}

  async start() {
    try {
      if (this.local) {
        this.onStatus?.('Joining device Wi-Fi…')
        await this.local.connect()
        if (this.closed) return
        this.onStatus?.('Connecting to CAN…')
      }
      const iceServers = this.local ? [] : await this.loadIceServers()
      if (this.closed) return
      const peer = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
      this.peer = peer
      const channel = peer.createDataChannel('data', { ordered: true })
      this.channel = channel
      this.connectTimer = setTimeout(() => this.fail(new Error('The CAN connection timed out. Reconnect to continue.')), 45000)
      channel.onopen = () => {
        clearTimeout(this.connectTimer)
        if (!this.closed) this.onOpen()
      }
      channel.binaryType = 'arraybuffer'
      channel.onmessage = ({ data }) => {
        if (this.closed) return
        try {
          const value = JSON.parse(typeof data === 'string' ? data : textDecoder.decode(data))
          if (value.type === 'can') {
            this.onPacket(value)
            if (!this.closed) channel.send(JSON.stringify({ type: 'canAck', sequence: value.sequence }))
          }
          if (value.type === 'carParams' && value.valid && typeof value.data?.carFingerprint === 'string') this.onFingerprint?.(value.data.carFingerprint)
          if (value.type === 'disconnect') this.fail(new Error(String(value.data)))
        } catch (error) {
          this.fail(error)
        }
      }
      channel.onclose = () => this.fail(new Error('WebRTC disconnected. Open the device stream again to reconnect.'))
      channel.onerror = () => this.fail(new Error('The CAN data channel failed. Reconnect to continue.'))
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed') this.fail(new Error('The WebRTC connection failed. Reconnect to continue.'))
      }
      await peer.setLocalDescription(await peer.createOffer())
      await waitForIceGathering(peer)
      if (this.closed) return
      const sdp = peer.localDescription?.sdp
      if (!sdp) throw new Error('Missing CAN connection offer')
      const request = { sdp: stripMdnsCandidates(sdp), cameras: [], bridgeServicesOut: this.onFingerprint ? ['can', 'carParams'] : ['can'] }
      const answer = this.local
        ? await this.local.startStream(request)
        : ((await this.app.callMethod(this.device, 'startStream', request, 40000)) as RTCSessionDescriptionInit)
      if (!this.closed) await peer.setRemoteDescription(answer)
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown) {
    if (this.closed) return
    this.stop()
    this.onError(error instanceof Error ? error : new Error(String(error)))
  }

  stop() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.connectTimer)
    this.channel?.close()
    this.peer?.close()
    this.channel = undefined
    this.peer = undefined
  }
}
