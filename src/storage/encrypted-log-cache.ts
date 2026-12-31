import { sha256Base64Url } from './crypto.ts'

const cacheName = 'asius-encrypted-logs-v1'
const textEncoder = new TextEncoder()

// Store ciphertext only. Callers must authorize each read before consulting this
// cache and must decrypt/authenticate its result with their current access keys.
export class EncryptedLogCache {
  private writes: Promise<unknown> = Promise.resolve()
  private accessOrder = new Map<string, number>()
  private accessClock = 0

  constructor(
    private storage: () => CacheStorage | undefined = () => globalThis.caches,
    private budget = 256 * 1024 * 1024,
    private maxEntries = 24,
  ) {}

  async read(scope: string, checksum: string, download: () => Promise<Uint8Array>, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const key = `https://asius.invalid/encrypted-log/${await sha256Base64Url(textEncoder.encode(`${scope}:${checksum}`))}`
    // Some native WebViews and private browser modes do not provide CacheStorage.
    const cache = await Promise.resolve()
      .then(() => this.storage()?.open(cacheName))
      .catch(() => undefined)
    const response = await cache?.match(key).catch(() => undefined)
    if (response) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      signal?.throwIfAborted()
      if ((await sha256Base64Url(bytes)) === checksum) {
        this.accessOrder.set(key, ++this.accessClock)
        return bytes
      }
      this.accessOrder.delete(key)
      await cache?.delete(key).catch(() => {})
    }
    const bytes = await download()
    signal?.throwIfAborted()
    if ((await sha256Base64Url(bytes)) !== checksum) throw new Error('File checksum mismatch')
    if (cache) void this.store(cache, key, bytes)
    return bytes
  }

  /** Wait for queued cache writes in tests or callers that need durable completion. */
  flush() {
    return this.writes.then(() => undefined)
  }

  private store(cache: Cache, key: string, bytes: Uint8Array) {
    if (bytes.byteLength > this.budget) return Promise.resolve()
    // Serialize writes and eviction so concurrent preloads cannot exceed the budget.
    this.writes = this.writes
      .then(async () => {
        await cache.delete(key)
        let total = bytes.byteLength
        const entries: { request: Request; size: number; order: number }[] = []
        let fallbackOrder = 0
        for (const request of await cache.keys()) {
          const entry = await cache.match(request)
          const size = Number(entry?.headers.get('content-length'))
          if (!Number.isFinite(size) || size <= 0) {
            await cache.delete(request)
            this.accessOrder.delete(request.url)
            continue
          }
          total += size
          entries.push({ request, size, order: this.accessOrder.get(request.url) ?? --fallbackOrder })
        }
        entries.sort((a, b) => a.order - b.order)
        while (entries.length >= this.maxEntries || total > this.budget) {
          const oldest = entries.shift()
          if (!oldest) break
          await cache.delete(oldest.request)
          this.accessOrder.delete(oldest.request.url)
          total -= oldest.size
        }
        await cache.put(key, new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) } }))
        this.accessOrder.set(key, ++this.accessClock)
      })
      .catch(() => {
        // Storage limits must not prevent an otherwise valid network download.
      })
    return this.writes
  }
}

export const encryptedLogCache = new EncryptedLogCache()
