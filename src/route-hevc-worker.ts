import { FMP4Demuxer, SegmentTranscoder, setLogLevel } from '@hevcjs/core'
import createDecoder from '@hevcjs/hevc-decode.js'
import wasmBinaryUrl from '../node_modules/@hevcjs/core/dist/wasm/hevc-decode.wasm?url'

setLogLevel('error')
Object.assign(globalThis, { HEVCDecoderModule: createDecoder })
let transcoder: SegmentTranscoder | undefined

self.onmessage = async (event: MessageEvent<{ id: number; kind: 'init' | 'media'; bytes: Uint8Array; media?: Uint8Array }>) => {
  const { id, kind, bytes } = event.data
  try {
    if (kind === 'init') {
      const demuxer = new FMP4Demuxer()
      await demuxer.parseInit(bytes)
      const track = demuxer.videoTrack
      if (!track || track.width <= 0 || track.height <= 0 || track.width * track.height > 4096 * 2160) throw new Error('Unsupported HEVC image size')
      // This temporary H.264 copy stays in the video element's buffer, which browsers cap near 150 MB.
      // 0.3 bits per pixel keeps 75 s of 1928x1208 video under that cap with little visible loss.
      transcoder = new SegmentTranscoder({ wasmBinaryUrl, fps: 20, bitrate: Math.round(track.width * track.height * 20 * 0.3) })
      await transcoder.init()
      await transcoder.processInitSegment(bytes)
      if (!event.data.media) throw new Error('HEVC recording contains no video fragment')
      const media = await transcoder.processMediaSegment(event.data.media)
      const result = transcoder.initResult
      if (!result || !media?.byteLength) throw new Error('HEVC recording contains no video frames')
      self.postMessage({ id, bytes: result.initSegment, codec: result.codec, media }, { transfer: [result.initSegment.buffer, media.buffer] })
    } else {
      if (!transcoder) throw new Error('HEVC decoder is not ready')
      const result = await transcoder.processMediaSegment(bytes)
      if (!result?.byteLength) throw new Error('HEVC fragment contains no video frames')
      self.postMessage({ id, bytes: result }, { transfer: [result.buffer] })
    }
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
}
