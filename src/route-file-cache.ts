import type { RouteBrowserFile } from './route-files.tsx'

type Pending<T> = { abort: AbortController; users: number; result: Promise<T> }
export const routeFileKey = (file: RouteBrowserFile) => `${file.path}:${file.storage?.checksumSha256 ?? ''}:${file.size}:${file.storage?.uploadedAt ?? 0}`

// One operation per revision. Consumers can cancel independently.
export class RouteFileRequests<T> {
  private pending = new Map<string, Pending<T>>()
  constructor(private read: (file: RouteBrowserFile, signal: AbortSignal) => Promise<T>) {}

  async load(file: RouteBrowserFile, signal: AbortSignal) {
    signal.throwIfAborted()
    const key = routeFileKey(file)
    let entry = this.pending.get(key)
    if (!entry) {
      const abort = new AbortController()
      const result = this.read(file, abort.signal)
      entry = { abort, result, users: 0 }
      this.pending.set(key, entry)
      const cleanup = () => {
        if (this.pending.get(key) === entry) this.pending.delete(key)
      }
      void result.then(cleanup, cleanup)
    }
    const request = entry
    request.users++
    return new Promise<T>((resolve, reject) => {
      let done = false
      const finish = () => {
        if (done) return false
        done = true
        signal.removeEventListener('abort', cancel)
        request.users--
        // A preload can become current in the same React effect pass.
        queueMicrotask(() => {
          if (!request.users && this.pending.get(key) === request) {
            this.pending.delete(key)
            request.abort.abort()
          }
        })
        return true
      }
      const cancel = () => {
        if (finish()) reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      void request.result.then(
        (log) => {
          if (finish()) resolve(log)
        },
        (error) => {
          if (finish()) reject(error)
        },
      )
    })
  }
}

// Scope decrypted data to this reader's authorization lifetime. Never persist it to disk.
export class RouteFileCache<T> extends RouteFileRequests<T> {
  private cache = new Map<string, T>()
  constructor(
    read: (file: RouteBrowserFile, signal: AbortSignal) => Promise<T>,
    private weight: (value: T) => number,
    private budget: number,
    private maxEntries = 3,
  ) {
    super(async (file, signal) => {
      const value = await read(file, signal)
      signal.throwIfAborted()
      this.set(file, value)
      return value
    })
  }

  get(file: RouteBrowserFile) {
    const key = routeFileKey(file)
    const log = this.cache.get(key)
    if (log) {
      this.cache.delete(key)
      this.cache.set(key, log)
    }
    return log
  }

  set(file: RouteBrowserFile, value: T) {
    if (this.weight(value) > this.budget) return
    const key = routeFileKey(file)
    this.cache.delete(key)
    this.cache.set(key, value)
    let total = [...this.cache.values()].reduce((total, value) => total + this.weight(value), 0)
    while (this.cache.size > this.maxEntries || total > this.budget) {
      const oldest = this.cache.keys().next().value!
      total -= this.weight(this.cache.get(oldest)!)
      this.cache.delete(oldest)
    }
  }

  override async load(file: RouteBrowserFile, signal: AbortSignal) {
    signal.throwIfAborted()
    return this.get(file) ?? super.load(file, signal)
  }
}
