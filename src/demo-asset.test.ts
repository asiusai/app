import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { Capacitor } from '@capacitor/core'
import { demoAssetUrl, fetchDemoAsset } from './demo-asset.ts'

const platform = spyOn(Capacitor, 'isNativePlatform')
const originalFetch = globalThis.fetch
afterAll(() => platform.mockRestore())
afterEach(() => {
  platform.mockReturnValue(false)
  globalThis.fetch = originalFetch
})

test('native demo requests use hosted samples; web development uses local samples', () => {
  platform.mockReturnValue(true)
  expect(demoAssetUrl('/demo-road.mp4')).toBe('https://app.asius.ai/demo-road.mp4')
  expect(demoAssetUrl('/demo-route-rlog.zst')).toBe('https://app.asius.ai/demo-route-rlog.zst')
  platform.mockReturnValue(false)
  expect(demoAssetUrl('/demo-road.mp4')).toBe('/demo-road.mp4')
})

test('hosted sample metadata uses HEAD without credentials or Capacitor range workarounds', async () => {
  platform.mockReturnValue(true)
  const abort = new AbortController()
  globalThis.fetch = (async (url, options) => {
    expect(url).toBe('https://app.asius.ai/demo-driver.mp4')
    expect(options).toEqual({ method: 'HEAD', signal: abort.signal, credentials: 'omit' })
    return new Response(null, { headers: { 'content-length': '123' } })
  }) as typeof fetch
  expect((await fetchDemoAsset('/demo-driver.mp4', { head: true, signal: abort.signal })).headers.get('content-length')).toBe('123')
})

test('failed sample requests explain the connection requirement and retain cancellation', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch
  await expect(fetchDemoAsset('/demo-road.mp4')).rejects.toThrow('internet connection')
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch')
  }) as unknown as typeof fetch
  await expect(fetchDemoAsset('/demo-road.mp4')).rejects.toThrow('internet connection')
  const abort = new AbortController()
  const reason = new Error('Demo closed')
  abort.abort(reason)
  await expect(fetchDemoAsset('/demo-road.mp4', { signal: abort.signal })).rejects.toBe(reason)
})
