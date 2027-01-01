type DecodedFragment = { bytes: Uint8Array; codec?: string; media?: Uint8Array }
type PoolWorker = { worker: Worker; queue: Promise<unknown>; busy: number; dead: boolean }

export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index])

// Software HEVC playback: decode in WebAssembly and re-encode as H.264 for the video element.
// Every recorded fragment starts with a keyframe, so a small worker pool transcodes several
// fragments at once. Output timestamps come from each source fragment, and every output
// fragment starts with a keyframe. Extra workers join only when their H.264 init segment
// matches the first worker's byte for byte. Terminating the workers cancels WASM work.
export class HevcPlayback {
  private workers: PoolWorker[] = []
  private readonly warming = new Set<PoolWorker>()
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
    this.warming.add(first)
    let result: DecodedFragment
    try {
      result = await this.request(first, 'init', bytes, signal, media)
    } catch (error) {
      this.terminate(first)
      throw error
    }
    if (generation !== this.generation || first.dead) {
      this.terminate(first)
      throw signal.aborted ? (signal.reason ?? new DOMException('Playback stopped', 'AbortError')) : new DOMException('Playback stopped', 'AbortError')
    }
    if (!result.codec || !result.media) {
      this.terminate(first)
      throw new Error('HEVC decoder did not return a playback format')
    }
    this.warming.delete(first)
    this.workers = [first]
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
    while (this.workers.length + this.warming.size < this.targetWorkers) {
      const candidate = this.spawn()
      this.warming.add(candidate)
      void this.request(candidate, 'init', bytes, this.poolAbort.signal, media)
        .then((other) => {
          this.warming.delete(candidate)
          if (generation !== this.generation || candidate.dead || !other.bytes || (expected && !sameBytes(other.bytes, expected))) {
            this.terminate(candidate)
            return
          }
          this.workers.push(candidate)
        })
        .catch(() => {
          this.terminate(candidate)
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
    return { worker: new Worker(new URL('./route-hevc-worker.ts', import.meta.url), { type: 'module' }), queue: Promise.resolve(), busy: 0, dead: false }
  }

  private terminate(item: PoolWorker) {
    this.warming.delete(item)
    this.workers = this.workers.filter((other) => other !== item)
    if (item.dead) return
    item.dead = true
    item.worker.terminate()
  }

  // One request at a time per worker, in the order the requests arrive.
  private request(item: PoolWorker, kind: 'init' | 'media', bytes: Uint8Array, signal: AbortSignal, media?: Uint8Array): Promise<DecodedFragment> {
    signal.throwIfAborted()
    if (item.dead) return Promise.reject(new Error('HEVC decoder worker stopped'))
    item.busy++
    const run = item.queue.then(() => this.send(item, kind, bytes, signal, media))
    item.queue = run.catch(() => {})
    return run.finally(() => {
      item.busy--
    })
  }

  private send(item: PoolWorker, kind: 'init' | 'media', bytes: Uint8Array, signal: AbortSignal, media?: Uint8Array): Promise<DecodedFragment> {
    signal.throwIfAborted()
    if (item.dead) return Promise.reject(new Error('HEVC decoder worker stopped'))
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
        this.terminate(item)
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
    for (const item of [...this.warming, ...this.workers]) this.terminate(item)
  }
}
