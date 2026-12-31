import { expect, test } from 'bun:test'
import { EncryptedLogCache } from './encrypted-log-cache.ts'
import { sha256Base64Url } from './crypto.ts'

function memoryStorage() {
  const entries = new Map<string, Response>()
  const key = (request: RequestInfo | URL) => (request instanceof Request ? request.url : String(request))
  const cache = {
    match: async (request: RequestInfo | URL) => entries.get(key(request))?.clone(),
    delete: async (request: RequestInfo | URL) => entries.delete(key(request)),
    keys: async () => [...entries.keys()].map((url) => new Request(url)),
    put: async (request: RequestInfo | URL, response: Response) => {
      entries.set(key(request), response.clone())
    },
  } as unknown as Cache
  return { entries, storage: { open: async () => cache } as unknown as CacheStorage }
}

test('encrypted files survive reader recreation and are scoped by origin, owner, path and checksum', async () => {
  const { storage, entries } = memoryStorage()
  const bytes = new Uint8Array([1, 2, 3])
  const checksum = await sha256Base64Url(bytes)
  let downloads = 0
  const download = async () => {
    downloads++
    return bytes
  }
  const scope = 'https://storage.test:owner:routes/one/0/rlog.zst'
  const cache = new EncryptedLogCache(() => storage)
  await cache.read(scope, checksum, download)
  await cache.flush()
  expect(await new EncryptedLogCache(() => storage).read(scope, checksum, download)).toEqual(bytes)
  expect(downloads).toBe(1)
  await new EncryptedLogCache(() => storage).read(scope.replace('owner', 'other'), checksum, download)
  expect(downloads).toBe(2)
  const replacement = new Uint8Array([4, 5])
  await cache.read(scope, await sha256Base64Url(replacement), async () => replacement)
  await cache.flush()
  expect(entries.size).toBe(3)
})

test('corrupt cache entries are replaced and unverified downloads are never cached', async () => {
  const { storage, entries } = memoryStorage()
  const cache = new EncryptedLogCache(() => storage)
  const bytes = new Uint8Array([1, 2])
  const checksum = await sha256Base64Url(bytes)
  await cache.read('one', checksum, async () => bytes)
  await cache.flush()
  entries.set([...entries.keys()][0]!, new Response('corrupt'))
  let downloads = 0
  expect(
    await cache.read('one', checksum, async () => {
      downloads++
      return bytes
    }),
  ).toEqual(bytes)
  await cache.flush()
  expect(downloads).toBe(1)
  await expect(cache.read('two', checksum, async () => new Uint8Array([8]))).rejects.toThrow('checksum')
  expect(entries.size).toBe(1)
})

test('encrypted cache evicts oldest uses by byte budget and entry count, including concurrent writes', async () => {
  const { storage, entries } = memoryStorage()
  const cache = new EncryptedLogCache(() => storage, 6, 2)
  const bytes = new Uint8Array([1, 2, 3])
  const checksum = await sha256Base64Url(bytes)
  let downloads = 0
  const download = async () => {
    downloads++
    return bytes
  }
  await cache.read('one', checksum, download)
  await cache.flush()
  await cache.read('two', checksum, download)
  await cache.flush()
  await cache.read('one', checksum, download)
  await cache.flush()
  await cache.read('three', checksum, download)
  await cache.flush()
  await cache.read('one', checksum, download)
  await cache.flush()
  expect(downloads).toBe(3)
  await cache.read('two', checksum, download)
  await cache.flush()
  expect(downloads).toBe(4)
  await Promise.all(['four', 'five', 'six'].map((scope) => cache.read(scope, checksum, download)))
  await cache.flush()
  expect(entries.size).toBe(2)
  expect([...entries.values()].reduce((sum, response) => sum + Number(response.headers.get('content-length')), 0)).toBeLessThanOrEqual(6)
  const large = new Uint8Array(7)
  await cache.read('large', await sha256Base64Url(large), async () => large)
  await cache.flush()
  expect(entries.size).toBe(2)
})

test('unavailable storage still verifies downloads; cancellation prevents loading', async () => {
  const bytes = new Uint8Array([3])
  const checksum = await sha256Base64Url(bytes)
  for (const storage of [
    () => undefined,
    () => {
      throw new Error('Storage disabled')
    },
  ]) {
    const cache = new EncryptedLogCache(storage)
    expect(await cache.read('one', checksum, async () => bytes)).toEqual(bytes)
    await expect(cache.read('two', checksum, async () => new Uint8Array([2]))).rejects.toThrow('checksum')
  }
  const abort = new AbortController()
  abort.abort()
  await expect(
    new EncryptedLogCache().read(
      'one',
      checksum,
      async () => {
        throw new Error('Unexpected download')
      },
      abort.signal,
    ),
  ).rejects.toHaveProperty('name', 'AbortError')
})

test('read returns verified bytes without waiting for the cache write', async () => {
  let release: (() => void) | undefined
  let markStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const storage = {
    open: async () =>
      ({
        match: async () => undefined,
        delete: async () => true,
        keys: async () => [],
        put: async () => {
          markStarted?.()
          await new Promise<void>((resolve) => {
            release = resolve
          })
        },
      }) as unknown as Cache,
  } as unknown as CacheStorage
  const bytes = new Uint8Array([9, 8, 7])
  const cache = new EncryptedLogCache(() => storage)
  expect(await cache.read('background-write', await sha256Base64Url(bytes), async () => bytes)).toEqual(bytes)
  await started
  release?.()
  await cache.flush()
})
