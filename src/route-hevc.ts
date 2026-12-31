type DecodedFragment = { bytes: Uint8Array; codec?: string; media?: Uint8Array }
type PoolWorker = { worker: Worker; queue: Promise<unknown>; busy: number }

export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index])

// Software HEVC playback: decode in WebAssembly and re-encode as H.264 for the video element.
// Every recorded fragment starts with a keyframe, so a small worker pool transcodes several
// fragments at once. Output timestamps come from each source fragment, and every output
// fragment starts with a keyframe. Extra workers join only when their H.264 init segment
// matches the first worker's byte for byte. Terminating the workers cancels WASM work.
export class HevcPlayback {
  private workers: PoolWorker[] = []
  private readonly pending = new Set<(error: Error) => void>()
  private poolAbort = new AbortController()
  private sequence = 0
  private generation = 0
  private targetWorkers = 1

  private source?: { init: Uint8Array; bytes: Uint8Array; codec: string }

  /** `workers` caps the pool. Each worker holds a few hundred MB while it converts. */
  constructor(private readonly options: { workers?: number } = {}) {}

  async prepare(bytes: Uint8Array, media: Uint8Array, signal: AbortSignal) {
    // Segments of one camera share their HEVC setup. Keep the pool and its H.264 init segment.
    if (this.workers.length && this.source && sameBytes(this.source.init, bytes)) {
      this.topUp(bytes, media, this.source.bytes)
      const { bytes: init, codec } = this.source
      return { bytes: init, codec, media: await this.transcode(media, signal) }
    }
    this.destroy()
    signal.throwIfAborted()
    if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot play HEVC. Use a browser with HEVC or WebCodecs support.')
    const generation = ++this.generation
    const first = this.spawn()
    this.workers = [first]
    const result = await this.request(first, 'init', bytes, signal, media)
    if (!result.codec || !result.media) throw new Error('HEVC decoder did not return a playback format')
    this.source = { init: bytes.slice(), bytes: result.bytes, codec: result.codec }
    // Leave one core for the page and the video decoder. Firefox stalls with more than one
    // transcoder at a time (tested with 2 and 4), so only Chromium browsers use the pool.
    const chromium = 'userAgentData' in navigator
    const extra = Math.max(0, Math.min(3, (this.options.workers ?? 4) - 1, Math.max(0, Math.floor((navigator.hardwareConcurrency ?? 2) / 2) - 1)))
    this.targetWorkers = chromium ? 1 + extra : 1
    this.topUp(bytes, media, result.bytes, generation)
    return { ...result, codec: result.codec, media: result.media }
  }

  private topUp(bytes: Uint8Array, media: Uint8Array, expected?: Uint8Array, generation = this.generation) {
    while (this.workers.length < this.targetWorkers) {
      const candidate = this.spawn()
      this.workers.push(candidate)
      void this.request(candidate, 'init', bytes, this.poolAbort.signal, media)
        .then((other) => {
          if (generation !== this.generation || !other.bytes || (expected && !sameBytes(other.bytes, expected))) {
            this.workers = this.workers.filter((worker) => worker !== candidate)
            candidate.worker.terminate()
          }
        })
        .catch(() => {
          this.workers = this.workers.filter((worker) => worker !== candidate)
          candidate.worker.terminate()
        })
    }
  }

  /** Transcodes one fragment on the least busy worker. Callers may run several at once. */
  async transcode(bytes: Uint8Array, signal: AbortSignal) {
    const worker = this.workers.reduce<PoolWorker | undefined>((best, item) => (!best || item.busy < best.busy ? item : best), undefined)
    if (!worker) throw new Error('HEVC decoder is not ready')
    return (await this.request(worker, 'media', bytes, signal)).bytes
  }

  private spawn(): PoolWorker {
    return { worker: new Worker(new URL('./route-hevc-worker.ts', import.meta.url), { type: 'module' }), queue: Promise.resolve(), busy: 0 }
  }

  // One request at a time per worker, in the order the requests arrive.
  private request(item: PoolWorker, kind: 'init' | 'media', bytes: Uint8Array, signal: AbortSignal, media?: Uint8Array): Promise<DecodedFragment> {
    signal.throwIfAborted()
    item.busy++
    const run = item.queue.then(() => this.send(item, kind, bytes, signal, media))
    item.queue = run.catch(() => {})
    return run.finally(() => {
      item.busy--
    })
  }

  private send(item: PoolWorker, kind: 'init' | 'media', bytes: Uint8Array, signal: AbortSignal, media?: Uint8Array): Promise<DecodedFragment> {
    signal.throwIfAborted()
    const { worker } = item
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        worker.removeEventListener('message', message)
        worker.removeEventListener('error', failure)
        signal.removeEventListener('abort', abort)
        this.pending.delete(fail)
      }
      const fail = (error: Error) => {
        cleanup()
        worker.terminate()
        this.workers = this.workers.filter((other) => other !== item)
        reject(error)
      }
      const message = (event: MessageEvent<DecodedFragment & { id: number; error?: string }>) => {
        if (event.data.id !== id) return
        if (event.data.error) return fail(new Error(`HEVC playback failed: ${event.data.error}`))
        cleanup()
        resolve(event.data)
      }
      const failure = () => fail(new Error('The HEVC decoder could not start. Reload the app and try again.'))
      const abort = () => fail(signal.reason ?? new DOMException('Playback stopped', 'AbortError'))
      const timer = setTimeout(() => fail(new Error('HEVC decoding took too long on this device.')), 30_000)
      this.pending.add(fail)
      worker.addEventListener('message', message)
      worker.addEventListener('error', failure)
      signal.addEventListener('abort', abort, { once: true })
      // The verified fragment can be cached by its caller. Do not detach that buffer.
      const copy = bytes.slice()
      const mediaCopy = media?.slice()
      try {
        worker.postMessage({ id, kind, bytes: copy, media: mediaCopy }, [copy.buffer, ...(mediaCopy ? [mediaCopy.buffer] : [])])
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  destroy() {
    this.source = undefined
    this.generation++
    this.poolAbort.abort(new DOMException('Playback stopped', 'AbortError'))
    this.poolAbort = new AbortController()
    for (const fail of [...this.pending]) fail(new DOMException('Playback stopped', 'AbortError'))
    for (const { worker } of this.workers) worker.terminate()
    this.workers = []
  }
}
