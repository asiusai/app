import type { AppClient } from './app-client.ts'
import { getIceServers, VideoPreparationError } from './turn.ts'
import { type CameraName, stripMdnsCandidates, waitForIceGathering } from './webrtc.ts'
import { parseInCarFrame, type InCarFrame } from './in-car-stream.ts'
import type { LocalVideoConnection } from './local-video.ts'
import { DEVICE_METHODS } from './device-methods.ts'

type TrackProcessor = { readable: ReadableStream<VideoFrame> }
type ProcessorConstructor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => TrackProcessor
type FrameCapture = { grabFrame: () => Promise<ImageBitmap> }
type CaptureConstructor = new (track: MediaStreamTrack) => FrameCapture
const processor = () => (globalThis as typeof globalThis & { MediaStreamTrackProcessor?: ProcessorConstructor }).MediaStreamTrackProcessor
const capture = () => (globalThis as unknown as { ImageCapture?: CaptureConstructor }).ImageCapture
// The device sends one H.264 WebRTC video track. Telemetry and controls use the ordered data channel.
// The SDP, with the DTLS fingerprints, travels only inside the authenticated device RPC.
// Every live view renders the track onto canvas. Car browsers never create a video element.
export class InCarVideo {
  private pc?: RTCPeerConnection
  private channel?: RTCDataChannel
  private reader?: ReadableStreamDefaultReader<VideoFrame>
  private track?: MediaStreamTrack
  private video?: HTMLVideoElement
  private closed = false
  private camera: CameraName = 'wideRoad'
  private cancelFrame?: () => void
  private telemetryTimer?: ReturnType<typeof setTimeout>
  private telemetryId = 0
  private telemetryRequest?: { id: number; at: number }
  private lastDecodedFrames = 0
  private decodedAt = 0
  private statsTimer?: ReturnType<typeof setInterval>
  private joiningWifi = false
  private ctx?: CanvasRenderingContext2D | null
  get active() {
    return !this.closed
  }
  /** Joining the device hotspot can wait for the user to approve Android's Wi-Fi prompt. */
  get waitingForLocalWifi() {
    return this.joiningWifi
  }
  constructor(
    private readonly app: AppClient,
    private readonly device: string,
    private readonly canvas: HTMLCanvasElement,
    private readonly onFrame: (width: number, height: number, camera: CameraName) => void,
    private readonly onStatus: (message: string) => void,
    private readonly loadIceServers = () => getIceServers(app, device),
    private readonly onState?: (frame: InCarFrame) => void,
    private readonly onDisconnect?: (message?: string, retryable?: boolean) => void,
    private readonly local?: LocalVideoConnection,
  ) {}

  async start() {
    try {
      if (!processor() && !capture() && /Tesla|QtCarBrowser/i.test(globalThis.navigator?.userAgent ?? '')) throw new Error('This browser does not support live camera canvas frames')
      if (this.local) {
        this.onStatus('Joining device Wi-Fi')
        this.joiningWifi = true
        try {
          await this.local.connect()
        } finally {
          this.joiningWifi = false
        }
        if (this.closed) return
        this.onStatus('Connecting camera')
      }
      // The device hotspot is a direct link: no TURN or STUN.
      const iceServers = this.local ? [] : await this.loadIceServers()
      if (this.closed) return
      const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
      this.pc = pc
      this.channel = pc.createDataChannel('data', { ordered: true })
      this.channel.onopen = () => {
        this.sendCamera()
        this.requestState()
      }
      this.channel.onclose = () => {
        if (!this.closed) this.onDisconnect?.('Camera connection closed')
      }
      this.channel.onmessage = ({ data }) => {
        if (this.closed || !this.onState || typeof data !== 'string') return
        try {
          const value = JSON.parse(data)
          if (value.type === 'disconnect') {
            const message = String(value.data)
            this.onStatus(message)
            this.stop()
            this.onDisconnect?.(message, false)
            return
          }
          const pending = this.telemetryRequest
          if (value.type !== 'inCarState' || !pending || value.id !== pending.id) return
          const frame = parseInCarFrame(value, pending.id, pending.at)
          this.telemetryRequest = undefined
          clearTimeout(this.telemetryTimer)
          if (performance.now() - pending.at < 2000) this.onState(frame)
          this.telemetryTimer = setTimeout(() => this.requestState(), 100)
        } catch {}
      }
      const transceiver = pc.addTransceiver('video', { direction: 'recvonly' })
      const h264 = RTCRtpReceiver.getCapabilities('video')?.codecs.filter((codec) => codec.mimeType.toLowerCase() === 'video/h264')
      if (h264?.length) transceiver.setCodecPreferences(h264)
      pc.ontrack = ({ track, receiver }) => {
        if (this.closed || track.kind !== 'video') {
          track.stop()
          return
        }
        this.track = track
        this.decodedAt = performance.now()
        const lowLatency = receiver as RTCRtpReceiver & { jitterBufferTarget?: number; playoutDelayHint?: number }
        if ('jitterBufferTarget' in lowLatency) lowLatency.jitterBufferTarget = 0
        if ('playoutDelayHint' in lowLatency) lowLatency.playoutDelayHint = 0
        void this.render(track).catch((error) => {
          if (!this.closed) {
            this.onStatus(String(error))
            this.onDisconnect?.('Could not display camera video', false)
          }
        })
      }
      pc.onconnectionstatechange = () => {
        if (!this.closed && ['failed', 'disconnected'].includes(pc.connectionState)) this.onStatus('Reconnecting camera')
        if (!this.closed && pc.connectionState === 'failed') this.onDisconnect?.('Camera connection failed')
      }
      await pc.setLocalDescription(await pc.createOffer())
      await waitForIceGathering(pc)
      if (this.closed) return
      const sdp = pc.localDescription?.sdp
      if (!sdp) throw new Error('Missing video offer')
      const request = { sdp: stripMdnsCandidates(sdp), cameras: [this.camera], bridgeServicesOut: [], inCar: true }
      const answer = this.local
        ? await this.local.startStream(request)
        : DEVICE_METHODS.startStream.result.parse(await this.app.callMethod(this.device, 'startStream', request, 40000))
      if (this.closed) return
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    } catch (error) {
      if (this.closed) return
      const message = error instanceof Error ? error.message : String(error)
      this.stop()
      this.onStatus(message)
      this.onDisconnect?.(message, !(error instanceof VideoPreparationError))
    }
  }

  switchCamera(camera: CameraName) {
    if (this.camera === camera) return
    this.camera = camera
    this.sendCamera()
  }

  private sendCamera() {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify({ type: 'livestreamCameraSwitch', data: { camera: this.camera } }))
  }

  private requestState() {
    if (this.closed || !this.onState || this.channel?.readyState !== 'open') return
    const id = ++this.telemetryId
    this.telemetryRequest = { id, at: performance.now() }
    this.channel.send(JSON.stringify({ type: 'inCarState', id }))
    this.telemetryTimer = setTimeout(() => this.requestState(), 2000)
  }

  private async render(track: MediaStreamTrack) {
    const Processor = processor()
    const Capture = capture()
    if (Processor || Capture) {
      if (!Processor && Capture) {
        const source = new Capture(track)
        // grabFrame may return the last decoded frame during a network stall.
        // Only fresh RTP decode progress counts as a new camera update.
        this.statsTimer = setInterval(() => {
          void this.pc
            ?.getStats()
            .then((report) => {
              report.forEach((stats) => {
                if (stats.type === 'inbound-rtp' && (stats.kind ?? stats.mediaType) === 'video' && stats.framesDecoded > this.lastDecodedFrames) {
                  this.lastDecodedFrames = stats.framesDecoded
                  this.decodedAt = performance.now()
                }
              })
            })
            .catch(() => {})
        }, 250)
        while (!this.closed && track.readyState === 'live') {
          const started = performance.now()
          const frame = await source.grabFrame()
          try {
            if (this.closed) break
            this.draw(frame, frame.width, frame.height)
            if (performance.now() - this.decodedAt < 750) this.onFrame(frame.width, frame.height, this.camera)
          } finally {
            frame.close()
          }
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, 50 - (performance.now() - started))))
        }
        return
      }
      const reader = new Processor!({ track, maxBufferSize: 1 }).readable.getReader()
      this.reader = reader
      while (!this.closed) {
        const { value: frame, done } = await reader.read()
        if (done) break
        try {
          if (this.closed) break
          const { displayWidth: width, displayHeight: height } = frame
          this.draw(frame, width, height)
          this.onFrame(width, height, this.camera)
        } finally {
          frame.close()
        }
      }
    } else {
      const video = document.createElement('video')
      this.video = video
      video.muted = video.defaultMuted = true
      video.volume = 0
      video.playsInline = true
      video.srcObject = new MediaStream([track])
      const draw = () => {
        if (this.closed || !video.videoWidth || !video.videoHeight) return
        this.draw(video, video.videoWidth, video.videoHeight)
        this.onFrame(video.videoWidth, video.videoHeight, this.camera)
      }
      let callback = 0
      if (video.requestVideoFrameCallback) {
        const next = () => {
          if (this.closed) return
          draw()
          callback = video.requestVideoFrameCallback(next)
        }
        callback = video.requestVideoFrameCallback(next)
        this.cancelFrame = () => video.cancelVideoFrameCallback(callback)
      } else {
        let frames = 0
        const timer = setInterval(() => {
          const count = video.getVideoPlaybackQuality().totalVideoFrames
          if (count !== frames) {
            frames = count
            draw()
          }
        }, 50)
        this.cancelFrame = () => clearInterval(timer)
      }
      await video.play()
    }
  }

  private draw(frame: CanvasImageSource, width: number, height: number) {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    // Keep an alpha surface so Chromium does not incorrectly hide the WebGL map behind this canvas.
    if (this.ctx === undefined) this.ctx = this.canvas.getContext('2d', { alpha: true })
    this.ctx?.drawImage(frame, 0, 0, width, height)
  }

  stop() {
    this.closed = true
    clearTimeout(this.telemetryTimer)
    clearInterval(this.statsTimer)
    this.telemetryRequest = undefined
    this.cancelFrame?.()
    this.cancelFrame = undefined
    void this.reader?.cancel().catch(() => {})
    this.reader = undefined
    this.track?.stop()
    if (this.video) {
      this.video.pause()
      this.video.srcObject = null
      this.video.load()
      this.video = undefined
    }
    this.channel?.close()
    if (this.pc) {
      this.pc.ontrack = this.pc.onconnectionstatechange = null
      for (const transceiver of this.pc.getTransceivers()) {
        transceiver.receiver.track.stop()
        if (this.pc.signalingState !== 'closed') transceiver.stop()
      }
      this.pc.close()
    }
    this.pc = undefined
  }
}
