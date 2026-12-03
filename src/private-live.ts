import type { AthenaCamera } from './webrtc.ts'

const cameras: AthenaCamera[] = ['road', 'wideRoad', 'driver']
const context = new TextEncoder().encode('asius-live-v1')
type LiveImage = (image: CanvasImageSource, width: number, height: number, camera: AthenaCamera) => void
type LiveFormat = 'h264' | 'jpeg'
const maxFrame = 2 * 1024 * 1024

function algorithm(counter: number) {
  if (counter >= 2 ** 20) throw new Error('Live key expired')
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, counter)
  return { name: 'AES-GCM', iv, additionalData: context }
}

// The device returns two fresh content keys inside the authenticated startStream response.
export class PrivateLive {
  private sent = 0
  private received = 0
  private writes = Promise.resolve()
  private queuedBytes = 0
  private reads = Promise.resolve()
  private closed = false
  private decoder?: VideoDecoder
  private codec?: string
  private frame?: { id: number; camera: AthenaCamera; pts: number; data: Uint8Array<ArrayBuffer>; offset: number }
  private decodedCameras = new Map<number, AthenaCamera>()

  static async format() {
    try {
      if ((await VideoDecoder.isConfigSupported({ codec: 'avc1.42001f' })).supported) return 'h264' as const
    } catch {}
    return 'jpeg' as const
  }

  static async create(keys: string, channel: RTCDataChannel, format: LiveFormat, draw: LiveImage, event: (text: string) => void, fail: (error: unknown) => void) {
    const bytes = Uint8Array.from(atob(keys), (c) => c.charCodeAt(0))
    if (bytes.length !== 64) throw new Error('Invalid Live keys')
    try {
      const receive = await crypto.subtle.importKey('raw', bytes.subarray(0, 32), 'AES-GCM', false, ['decrypt'])
      const send = await crypto.subtle.importKey('raw', bytes.subarray(32), 'AES-GCM', false, ['encrypt'])
      return new PrivateLive(receive, send, channel, format, draw, event, fail)
    } finally {
      bytes.fill(0)
    }
  }

  private constructor(
    private readonly rx: CryptoKey,
    private readonly tx: CryptoKey,
    private readonly channel: RTCDataChannel,
    private readonly format: LiveFormat,
    private readonly draw: LiveImage,
    private readonly event: (text: string) => void,
    private readonly fail: (error: unknown) => void,
  ) {}

  private abort = (error: unknown) => {
    if (this.closed) return
    this.close()
    this.fail(error)
  }

  send(value: unknown) {
    this.writes = this.writes
      .then(async () => {
        if (this.closed) return
        const record = await crypto.subtle.encrypt(algorithm(++this.sent), this.tx, new TextEncoder().encode(JSON.stringify(value)))
        if (!this.closed) this.channel.send(record)
      })
      .catch(this.abort)
  }

  receive(record: ArrayBuffer) {
    if (this.closed) return
    if (!(record instanceof ArrayBuffer) || !record.byteLength || record.byteLength > maxFrame || this.queuedBytes + record.byteLength > 16 * 1024 * 1024) {
      this.abort(new Error('Invalid Live packet'))
      return
    }
    this.queuedBytes += record.byteLength
    this.reads = this.reads
      .then(async () => {
        if (this.closed) return
        this.queuedBytes -= record.byteLength
        const data = new Uint8Array(await crypto.subtle.decrypt(algorithm(++this.received), this.rx, record))
        if (this.closed) return
        if (data[0] === 0) {
          this.event(new TextDecoder().decode(data.subarray(1)))
          return
        }
        let start = 1
        if (data[0] === 1) {
          const view = new DataView(data.buffer)
          const size = view.getUint32(6)
          const camera = cameras[data[5]!]
          if (this.frame || !size || size > maxFrame || !camera) throw new Error('Invalid Live frame')
          this.frame = { id: view.getUint32(1), camera, pts: view.getUint32(10), data: new Uint8Array(size), offset: 0 }
          start = 14
        } else if (data[0] !== 2) throw new Error('Unknown Live packet')
        const frame = this.frame
        if (!frame) throw new Error('Missing Live frame')
        frame.data.set(data.subarray(start), frame.offset)
        frame.offset += data.length - start
        if (frame.offset !== frame.data.length) return
        this.frame = undefined
        if (this.format === 'jpeg') {
          const image = await createImageBitmap(new Blob([frame.data], { type: 'image/jpeg' }))
          try {
            if (!this.closed) this.draw(image, image.width, image.height, frame.camera)
          } finally {
            image.close()
          }
        } else this.decode(frame.data, frame.pts, frame.camera)
        this.send({ type: 'frameAck', frame: frame.id })
      })
      .catch(this.abort)
    return this.reads
  }

  private decode(data: Uint8Array<ArrayBuffer>, pts: number, camera: AthenaCamera) {
    let key = false
    for (let i = 2; i + 4 < data.length; i++) {
      if (data[i] !== 1 || data[i - 1] || data[i - 2]) continue
      const nal = data[i + 1]! & 31
      if (nal === 5) key = true
      if (nal !== 7) continue
      const codec = 'avc1.' + Array.from(data.subarray(i + 2, i + 5), (b) => b.toString(16).padStart(2, '0')).join('')
      if (this.codec === codec) continue
      this.decoder?.close()
      this.decodedCameras.clear()
      this.decoder = new VideoDecoder({
        error: this.abort,
        output: (image) => {
          try {
            const source = this.decodedCameras.get(image.timestamp)
            this.decodedCameras.delete(image.timestamp)
            if (!this.closed && source) this.draw(image, image.displayWidth, image.displayHeight, source)
          } finally {
            image.close()
          }
        },
      })
      this.decoder.configure({ codec, optimizeForLatency: true })
      this.codec = codec
    }
    if (!this.decoder) throw new Error('Missing H.264 configuration')
    const timestamp = Math.round((pts * 100) / 9)
    if (this.decodedCameras.size >= 64) throw new Error('Live decoder stalled')
    this.decodedCameras.set(timestamp, camera)
    this.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data }))
  }

  close() {
    this.closed = true
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.frame = undefined
    this.decodedCameras.clear()
  }
}
