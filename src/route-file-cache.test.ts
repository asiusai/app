import { expect, test } from 'bun:test'
import { RouteFileCache } from './route-file-cache.ts'
import type { RouteBrowserFile } from './route-files.tsx'

const file = (segment: number): RouteBrowserFile => ({ path: `routes/one/${segment}/rlog.zst`, name: 'rlog.zst', segment, size: 2 })
const signal = new AbortController().signal

test('raw file cache respects its byte budget and keeps oversized downloads transient', async () => {
  const cache = new RouteFileCache(
    async (file) => new Uint8Array(file.size),
    (bytes) => bytes.byteLength,
    4,
  )
  for (let index = 0; index < 3; index++) await cache.load(file(index), signal)
  expect(cache.get(file(0))).toBeUndefined()
  expect(cache.get(file(1))).toHaveLength(2)
  const large = { ...file(3), size: 5 }
  expect(await cache.load(large, signal)).toHaveLength(5)
  expect(cache.get(large)).toBeUndefined()
})

test('separate authorization readers cannot share cached private bytes', async () => {
  const a = new RouteFileCache(
    async () => new Uint8Array([1]),
    (bytes) => bytes.byteLength,
    10,
  )
  const b = new RouteFileCache(
    async () => {
      throw new Error('Access denied')
    },
    (bytes: Uint8Array) => bytes.byteLength,
    10,
  )
  await a.load(file(0), signal)
  await expect(b.load(file(0), signal)).rejects.toThrow('Access denied')
})
