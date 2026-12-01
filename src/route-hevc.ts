type DecodedFragment = { bytes: Uint8Array; codec?: string; media?: Uint8Array }

// One fragment at a time. Terminating the worker also cancels WASM work during seeks.
export class HevcPlayback {
  private worker?: Worker
  private pending?: (error: Error) => void
  private sequence = 0

  async prepare(bytes: Uint8Array, media: Uint8Array, signal: AbortSignal) {
    this.destroy()
    signal.throwIfAborted()
    if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot play HEVC. Use a browser with HEVC or WebCodecs support.')
    this.worker = new Worker(new URL('./route-hevc-worker.ts', import.meta.url), { type: 'module' })
    const result = await this.request('init', bytes, signal, media)
    if (!result.codec || !result.media) throw new Error('HEVC decoder did not return a playback format')
    return { ...result, codec: result.codec, media: result.media }
  }

  async transcode(bytes: Uint8Array, signal: AbortSignal) {
    return (await this.request('media', bytes, signal)).bytes
  }

  private request(kind: 'init' | 'media', bytes: Uint8Array, signal: AbortSignal, media?: Uint8Array): Promise<DecodedFragment> {
    signal.throwIfAborted()
    const worker = this.worker
    if (!worker) return Promise.reject(new Error('HEVC decoder is not ready'))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        worker.removeEventListener('message', message)
        worker.removeEventListener('error', failure)
        signal.removeEventListener('abort', abort)
        this.pending = undefined
      }
      const fail = (error: Error) => {
        cleanup()
        worker.terminate()
        if (this.worker === worker) this.worker = undefined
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
      this.pending = fail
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
    this.pending?.(new DOMException('Playback stopped', 'AbortError'))
    this.worker?.terminate()
    this.worker = undefined
  }
}
