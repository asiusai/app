import { mp4AudioCodecs } from './mp4-playback.ts'
import { playbackMediaSource, recordingCodec, useSoftwareHevc, type HevcDecoderPreference, type PlaybackDecoder } from './route-decoder.ts'

export type PlaybackFragment = { kind: 'init' | 'media'; offset: number; length: number; timeMs?: number; durationMs?: number }
export type PlaybackManifest = { codec: string; contentType: string; fragments: PlaybackFragment[]; startOffsetMs?: number }
export type PlaybackFile = {
  segment: number
  durationSeconds?: number
  manifest: (signal: AbortSignal, timingOnly?: boolean) => Promise<PlaybackManifest>
  read: (fragment: PlaybackFragment, signal: AbortSignal) => Promise<Uint8Array>
}

const abortError = () => new DOMException('Playback stopped', 'AbortError')
class DecodeError extends Error {}
const once = (target: EventTarget, type: string, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      target.removeEventListener(type, success)
      target.removeEventListener('error', failure)
      signal.removeEventListener('abort', abort)
    }
    const success = () => {
      cleanup()
      resolve()
    }
    const failure = () => {
      cleanup()
      reject(new DecodeError('Video decoding failed. Retry playback or change the HEVC decoding setting.'))
    }
    const abort = () => {
      cleanup()
      reject(signal.reason ?? abortError())
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('The video player did not respond. Retry playback.'))
    }, 30_000)
    target.addEventListener(type, success, { once: true })
    target.addEventListener('error', failure, { once: true })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })

const bufferedAhead = (video: HTMLMediaElement) => {
  for (let index = 0; index < video.buffered.length; index++) {
    if (video.buffered.start(index) <= video.currentTime && video.buffered.end(index) > video.currentTime) return video.buffered.end(index) - video.currentTime
  }
  return 0
}

const progress = (video: HTMLMediaElement, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      video.removeEventListener('timeupdate', done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, 250)
    video.addEventListener('timeupdate', done, { once: true })
    signal.addEventListener('abort', done, { once: true })
  })

export class RoutePlayback {
  private readonly lifetime = new AbortController()
  private requestController?: AbortController
  private mediaSource?: MediaSource
  private sourceBuffer?: SourceBuffer
  private sourceUrl = ''
  private loadQueue: Promise<void> = Promise.resolve()
  private generation = 0
  private contentType = ''
  private baseSegment = 0
  private switching = false
  private playing = false
  private browserHevcFailed = false
  private softwareHevcFailed = false
  private switchingTime = 0
  private hevc?: import('./route-hevc.ts').HevcPlayback
  private readonly decoders = new Map<number, PlaybackDecoder>()
  private readonly fileEnds = new Map<number, number>()
  private readonly fileStarts = new Map<number, number>()
  private reportedDecoder?: PlaybackDecoder
  duration = 0

  constructor(
    private readonly video: HTMLMediaElement,
    private readonly files: PlaybackFile[],
    private readonly onError: (error: Error) => void,
    private readonly options: { hevcDecoder?: HevcDecoderPreference; onDecoder?: (decoder: PlaybackDecoder) => void; hevcWorkers?: number } = {},
  ) {}

  async start(initialTime = 0) {
    if (!this.files.length) throw new Error('No video is available for this camera')
    const signal = this.lifetime.signal
    this.baseSegment = this.files[0].segment
    const target = Math.max(
      0,
      this.files.findLastIndex((file) => (file.segment - this.baseSegment) * 60 <= initialTime),
    )
    const firstFile = this.files[target]
    const lastFile = this.files.at(-1)!
    const [first, last] = lastFile === firstFile ? [await firstFile.manifest(signal), undefined] : await Promise.all([firstFile.manifest(signal), lastFile.manifest(signal, true)])
    const resolvedLast = last ?? first
    signal.throwIfAborted()
    const lastMedia = resolvedLast.fragments.filter((fragment) => fragment.kind === 'media')
    const end = lastMedia.at(-1)
    if (!end) throw new Error('This recording contains no video frames')
    this.duration = (lastFile.segment - this.baseSegment) * 60 + ((resolvedLast.startOffsetMs ?? 0) + (end.timeMs ?? 0) + (end.durationMs ?? 0) - (lastMedia[0].timeMs ?? 0)) / 1000
    let prepared = await this.prepare(firstFile, first, initialTime, signal)
    try {
      await this.openSource(prepared.contentType, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof DecodeError) || prepared.hevc || recordingCodec(first.codec) !== 'HEVC' || this.softwareHevcFailed) throw error
      this.browserHevcFailed = true
      prepared = await this.prepare(firstFile, first, initialTime, signal)
      await this.openSource(prepared.contentType, signal)
    }
    this.video.addEventListener('seeking', this.onSeeking)
    this.video.addEventListener('error', this.onVideoError)
    this.video.addEventListener('play', this.onPlay)
    this.video.addEventListener('pause', this.onPause)
    this.video.addEventListener('waiting', this.skipGap)
    this.video.addEventListener('timeupdate', this.skipGap)
    this.video.addEventListener('timeupdate', this.reportDecoder)
    const time = Math.max((firstFile.segment - this.baseSegment) * 60 + (first.startOffsetMs ?? 0) / 1000, Math.min(initialTime, Math.max(0, this.duration - 0.05)))
    this.restart(time, false, prepared)
    if (time) this.video.currentTime = time
  }

  private async prepare(file: PlaybackFile, manifest: PlaybackManifest, time: number, signal: AbortSignal) {
    const Source = playbackMediaSource()
    const codec = recordingCodec(manifest.codec)
    const nativeSupported = Source.isTypeSupported(manifest.contentType) && !(codec === 'HEVC' && this.browserHevcFailed)
    let reason: string | undefined
    const init = await file.read(manifest.fragments[0], signal)
    signal.throwIfAborted()
    if (useSoftwareHevc(manifest.codec, nativeSupported, this.options.hevcDecoder)) {
      const { HevcPlayback } = await import('./route-hevc.ts')
      signal.throwIfAborted()
      this.hevc ??= new HevcPlayback({ workers: this.options.hevcWorkers })
      const fragments = manifest.fragments.filter((fragment) => fragment.kind === 'media')
      const origin = fragments[0]?.timeMs ?? 0
      const localTime = (time - (file.segment - this.baseSegment) * 60) * 1000 - (manifest.startOffsetMs ?? 0)
      const first = fragments.find((fragment) => (fragment.timeMs ?? 0) + (fragment.durationMs ?? 0) - origin > localTime) ?? fragments.at(-1)
      if (!first) throw new Error('This recording contains no video frames')
      // Read and verify before trying a decoder. Never fall back around failed integrity checks.
      const bytes = await file.read(first, signal)
      try {
        const result = await this.hevc.prepare(init, bytes, signal)
        const codecs = [...new Set([...result.codec.split(',').map((value) => value.trim()), ...mp4AudioCodecs(result.bytes)])]
        const contentType = `video/mp4; codecs="${codecs.join(', ')}"`
        if (!Source.isTypeSupported(contentType)) throw new Error('This browser cannot play the software decoder output.')
        this.decoders.set(file.segment, { codec, mode: 'software' })
        return { init: result.bytes, contentType, hevc: this.hevc, first: { fragment: first, bytes: result.media } }
      } catch (error) {
        signal.throwIfAborted()
        this.hevc.destroy()
        this.softwareHevcFailed = true
        if (!nativeSupported) throw error
        reason = `Software decoding is unavailable. ${error instanceof Error ? error.message : String(error)}`
      }
    }
    this.hevc?.destroy()
    this.decoders.set(file.segment, { codec, mode: 'browser', reason })
    return { init, contentType: manifest.contentType, hevc: undefined, first: undefined }
  }

  private async openSource(contentType: string, signal: AbortSignal) {
    const Source = playbackMediaSource()
    if (!Source.isTypeSupported(contentType)) throw new Error('This browser cannot decode this recording. Try another browser.')
    const previousUrl = this.sourceUrl
    this.mediaSource = new Source()
    this.video.disableRemotePlayback = true
    this.sourceUrl = URL.createObjectURL(this.mediaSource)
    const opened = once(this.mediaSource, 'sourceopen', signal)
    this.video.src = this.sourceUrl
    if (previousUrl) URL.revokeObjectURL(previousUrl)
    await opened
    signal.throwIfAborted()
    this.contentType = contentType
    try {
      this.sourceBuffer = this.mediaSource.addSourceBuffer(this.contentType)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotSupportedError') throw new DecodeError(error.message)
      throw error
    }
    this.sourceBuffer.mode = 'segments'
    this.mediaSource.duration = this.duration
  }

  private onPlay = () => {
    this.playing = true
  }
  private onPause = () => {
    if (!this.switching && !this.video.error) this.playing = false
  }
  private retrySoftware() {
    if (this.lifetime.signal.aborted || this.browserHevcFailed || this.softwareHevcFailed || !/\b(hvc1|hev1)\b/i.test(this.contentType)) return false
    this.browserHevcFailed = true
    this.restart(this.switching ? this.switchingTime : this.video.currentTime, false)
    return true
  }
  private onVideoError = () => {
    const code = this.video.error?.code
    if ((code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) && this.retrySoftware()) return
    this.onError(new Error(this.video.error?.message || 'Video could not be decoded. Retry or use an updated browser.'))
  }
  private reportDecoder = () => {
    const segment = this.baseSegment + Math.floor(this.video.currentTime / 60)
    const decoder = this.decoders.get(segment)
    if (decoder && decoder !== this.reportedDecoder) {
      this.reportedDecoder = decoder
      this.options.onDecoder?.(decoder)
    }
  }

  private onSeeking = () => {
    if (!this.switching && bufferedAhead(this.video) < 0.25) this.restart(this.video.currentTime, true)
  }

  private skipGap = () => {
    if (bufferedAhead(this.video) > 0.15) return
    for (let index = 0; index < this.video.buffered.length; index++) {
      const start = this.video.buffered.start(index)
      if (start > this.video.currentTime + 0.15) {
        // A buffered range can belong to an earlier seek. Missing downloads must
        // stall at the current frame, never skip recorded footage to that range.
        const hasRecording = this.files.some((file) => {
          const offset = this.fileStarts.get(file.segment) ?? (file.segment - this.baseSegment) * 60
          const end = this.fileEnds.get(file.segment) ?? offset + (file.durationSeconds ?? 60)
          return offset < start - 0.15 && end > this.video.currentTime + 0.15
        })
        if (start - this.video.currentTime <= 0.25 || !hasRecording) this.video.currentTime = start
        return
      }
    }
  }

  private restart(time: number, clear: boolean, prepared?: Awaited<ReturnType<RoutePlayback['prepare']>>) {
    this.requestController?.abort(abortError())
    const controller = new AbortController()
    this.requestController = controller
    const generation = ++this.generation
    this.loadQueue = this.loadQueue
      .catch(() => {})
      .then(async () => {
        if (this.lifetime.signal.aborted || generation !== this.generation) return
        if (clear && this.sourceBuffer?.buffered.length) await this.update(() => this.sourceBuffer!.remove(0, this.duration), controller.signal)
        await this.loadFrom(time, controller.signal, prepared)
      })
      .catch((error) => {
        if (!controller.signal.aborted && !this.lifetime.signal.aborted) {
          if (error instanceof DecodeError && this.retrySoftware()) return
          this.onError(error instanceof Error ? error : new Error(String(error)))
        }
        this.switching = false
      })
  }

  private async update(operation: () => void, signal: AbortSignal) {
    const buffer = this.sourceBuffer!
    if (buffer.updating) await once(buffer, 'updateend', this.lifetime.signal)
    signal.throwIfAborted()
    const done = once(buffer, 'updateend', signal)
    try {
      operation()
    } catch (error) {
      void done.catch(() => {})
      throw error
    }
    await done
  }

  // Appends with room: a full buffer drops played video and waits for playback to move on.
  private async append(bytes: Uint8Array, signal: AbortSignal) {
    for (;;) {
      try {
        return await this.update(() => this.sourceBuffer!.appendBuffer(bytes as Uint8Array<ArrayBuffer>), signal)
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) throw error
        const buffer = this.sourceBuffer!
        if (buffer.buffered.length && buffer.buffered.start(0) < this.video.currentTime - 2) await this.update(() => buffer.remove(0, this.video.currentTime - 2), signal)
        else await progress(this.video, signal)
      }
    }
  }

  private async loadFrom(time: number, signal: AbortSignal, initial?: Awaited<ReturnType<RoutePlayback['prepare']>>) {
    let buffer = this.sourceBuffer!
    for (const [fileIndex, file] of this.files.entries()) {
      const segmentStart = (file.segment - this.baseSegment) * 60
      if (segmentStart + (file.durationSeconds ?? 60) <= time || segmentStart >= this.duration) continue
      signal.throwIfAborted()
      const manifest = await file.manifest(signal)
      // Verify the next segment's index and key, and fetch its init segment, while this one plays.
      void this.files[fileIndex + 1]?.manifest(signal).catch(() => {})
      const offset = segmentStart + (manifest.startOffsetMs ?? 0) / 1000
      this.fileStarts.set(file.segment, offset)
      const media = manifest.fragments.filter((fragment) => fragment.kind === 'media')
      const last = media.at(-1)
      if (last) this.fileEnds.set(file.segment, offset + ((last.timeMs ?? 0) + (last.durationMs ?? 0) - (media[0]?.timeMs ?? 0)) / 1000)
      const prepared = initial ?? (await this.prepare(file, manifest, time, signal))
      initial = undefined
      let resume: { playing: boolean; rate: number; autoplay: boolean } | undefined
      if (prepared.contentType !== this.contentType) {
        // Qcamera can include audio while full cameras contain only video.
        // A new MediaSource permits both codec and track-count changes.
        while (time < offset && this.video.currentTime < offset - 0.05) {
          signal.throwIfAborted()
          if (!this.video.paused && buffer.buffered.length && (this.video.currentTime >= buffer.buffered.end(buffer.buffered.length - 1) - 0.05 || (this.video.readyState < 3 && bufferedAhead(this.video) < 0.25))) break
          await progress(this.video, signal)
        }
        signal.throwIfAborted()
        resume = { playing: this.playing, rate: this.video.playbackRate, autoplay: this.video.autoplay }
        this.video.autoplay = false
        this.switching = true
        this.switchingTime = Math.max(offset, time)
        await this.openSource(prepared.contentType, signal)
        this.video.currentTime = this.switchingTime
        buffer = this.sourceBuffer!
      }
      const fragments = manifest.fragments.filter((fragment) => fragment.kind === 'media')
      const origin = (fragments[0]?.timeMs ?? 0) / 1000
      await this.update(() => {
        buffer.timestampOffset = offset - origin
        buffer.appendBuffer(prepared.init as Uint8Array<ArrayBuffer>)
      }, signal)
      const wanted = fragments.filter((fragment) => offset + ((fragment.timeMs ?? 0) + (fragment.durationMs ?? 0)) / 1000 - origin > time)
      // Fetch, and for software HEVC transcode, several fragments ahead. One request at a time
      // spends most of each fragment waiting on network latency.
      const ahead = prepared.hevc ? 5 : 3
      const jobs: (Promise<Uint8Array> | undefined)[] = []
      const job = (fragment: PlaybackFragment) => {
        if (prepared.first?.fragment === fragment) return Promise.resolve(prepared.first.bytes)
        const read = file.read(fragment, signal)
        const result = prepared.hevc ? read.then((bytes) => prepared.hevc!.transcode(bytes, signal)) : read
        result.catch(() => {})
        return result
      }
      for (let index = 0; index < wanted.length; index++) {
        while (!signal.aborted && bufferedAhead(this.video) >= Math.max(45, this.video.playbackRate * 15)) await progress(this.video, signal)
        signal.throwIfAborted()
        for (let next = index; next < Math.min(wanted.length, index + ahead); next++) jobs[next] ??= job(wanted[next])
        const bytes = await jobs[index]!
        jobs[index] = undefined
        if (this.video.currentTime > 45 && buffer.buffered.length && buffer.buffered.start(0) < this.video.currentTime - 30) await this.update(() => buffer.remove(0, this.video.currentTime - 30), signal)
        await this.append(bytes, signal)
        if (resume) {
          this.video.playbackRate = resume.rate
          if (resume.playing) void this.video.play().catch(() => {})
          else this.video.pause()
          this.video.autoplay = resume.autoplay
          resume = undefined
          this.switching = false
        }
        this.reportDecoder()
        this.skipGap()
      }
    }
    if (!signal.aborted && this.mediaSource?.readyState === 'open' && !buffer.updating) this.mediaSource.endOfStream()
  }

  destroy() {
    this.lifetime.abort(abortError())
    this.requestController?.abort(abortError())
    this.hevc?.destroy()
    this.video.removeEventListener('seeking', this.onSeeking)
    this.video.removeEventListener('error', this.onVideoError)
    this.video.removeEventListener('play', this.onPlay)
    this.video.removeEventListener('pause', this.onPause)
    this.video.removeEventListener('waiting', this.skipGap)
    this.video.removeEventListener('timeupdate', this.skipGap)
    this.video.removeEventListener('timeupdate', this.reportDecoder)
    if (this.sourceBuffer?.updating) this.sourceBuffer.abort()
    this.video.removeAttribute('src')
    this.video.load()
    if (this.sourceUrl) URL.revokeObjectURL(this.sourceUrl)
  }
}
