import { routeFileLabel, type RouteBrowserFile } from './route-files.tsx'

export function routeDownloadName(file: Pick<RouteBrowserFile, 'path' | 'name'>, all = false) {
  const name = routeFileLabel(file.name)
  if (all) return `${file.path.split('/')[1]}-${name}${file.name.endsWith('.mp4') ? '' : '.zip'}`
  return `${file.path
    .slice(0, file.path.lastIndexOf('/') + 1)
    .replace(/^routes\//, '')
    .replaceAll('/', '-')}${name}`
}

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024

// Remux encoded packets. Do not decode or re-encode camera recordings.
export async function joinRouteVideos(load: (() => Promise<Blob>)[], signal: AbortSignal, progress: (fraction: number) => void = () => {}) {
  const { Input, BlobSource, MP4, Output, BufferTarget, Mp4OutputFormat, EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } = await import('mediabunny')
  const target = new BufferTarget()
  const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'in-memory' }) })
  let videoSource: InstanceType<typeof EncodedVideoPacketSource> | undefined
  let audioSource: InstanceType<typeof EncodedAudioPacketSource> | undefined
  let configuration: string | undefined
  let offset = 0
  let bytes = 0
  const configKey = (config: any) => JSON.stringify(config, (key, value) => (key === 'description' && value ? Array.from(new Uint8Array(value.buffer ?? value, value.byteOffset ?? 0, value.byteLength)) : value))
  try {
    for (let index = 0; index < load.length; index++) {
      signal.throwIfAborted()
      const blob = await load[index]()
      bytes += blob.size
      if (bytes > MAX_DOWNLOAD_BYTES) throw new Error('This download exceeds 512 MB. Download individual segments instead.')
      const input = new Input({ source: new BlobSource(blob), formats: [MP4] })
      try {
        const video = await input.getPrimaryVideoTrack()
        const audio = await input.getPrimaryAudioTrack()
        if (!video?.codec) throw new Error('A recording has no supported video track.')
        const videoConfig = await video.getDecoderConfig()
        const audioConfig = audio && (await audio.getDecoderConfig())
        const key = configKey([videoConfig, audioConfig])
        if (configuration !== undefined && configuration !== key) throw new Error('Camera or audio settings changed between segments. Download these segments separately.')
        if (!videoSource) {
          configuration = key
          videoSource = new EncodedVideoPacketSource(video.codec)
          output.addVideoTrack(videoSource)
          if (audio?.codec) {
            audioSource = new EncodedAudioPacketSource(audio.codec)
            output.addAudioTrack(audioSource)
          }
          await output.start()
        }
        const start = Math.min(await video.getFirstTimestamp(), audio ? await audio.getFirstTimestamp() : Infinity)
        let end = offset
        await Promise.all([
          (async () => {
            for await (const packet of new EncodedPacketSink(video).packets()) {
              signal.throwIfAborted()
              const timestamp = packet.timestamp - start + offset
              await videoSource!.add(packet.clone({ timestamp }), videoConfig ? { decoderConfig: videoConfig } : undefined)
              end = Math.max(end, timestamp + packet.duration)
            }
          })(),
          (async () => {
            if (!audio || !audioSource) return
            for await (const packet of new EncodedPacketSink(audio).packets()) {
              signal.throwIfAborted()
              const timestamp = packet.timestamp - start + offset
              await audioSource.add(packet.clone({ timestamp }), audioConfig ? { decoderConfig: audioConfig } : undefined)
              end = Math.max(end, timestamp + packet.duration)
            }
          })(),
        ])
        offset = end
        progress((index + 1) / load.length)
      } finally {
        input.dispose()
      }
    }
    if (!videoSource) throw new Error('No video segments are available.')
    signal.throwIfAborted()
    await output.finalize()
    return new Blob([target.buffer!], { type: 'video/mp4' })
  } catch (error) {
    await output.cancel()
    throw error
  }
}

export async function downloadRouteGroup(files: RouteBrowserFile[], read: (file: RouteBrowserFile) => Promise<Blob>, signal: AbortSignal) {
  const ordered = [...files].sort((a, b) => a.segment - b.segment)
  if (!ordered.length || ordered.some((file) => file.name !== ordered[0].name || !file.storage?.uploadedAt)) throw new Error('Upload every segment of this file first.')
  if (ordered.reduce((sum, file) => sum + file.size, 0) > MAX_DOWNLOAD_BYTES) throw new Error('This download exceeds 512 MB. Download individual segments instead.')
  if (ordered[0].name.endsWith('.mp4'))
    return joinRouteVideos(
      ordered.map((file) => () => read(file)),
      signal,
    )
  const entries: Record<string, Uint8Array> = {}
  for (const file of ordered) {
    signal.throwIfAborted()
    entries[file.path.replace(/^routes\//, '').replaceAll('/', '-')] = new Uint8Array(await (await read(file)).arrayBuffer())
  }
  const { zip } = await import('fflate')
  return new Promise<Blob>((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = zip(entries, { level: 0 }, (error, data) => {
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(new Blob([data as BlobPart], { type: 'application/zip' }))
    })
    const abort = () => {
      cancel()
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}
