// Run against Vite. Uses the bundled route and synthetic ciphertext, never device data.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const base = (process.env.APP_ORIGIN ?? 'http://127.0.0.1:4100').replace(/\/$/, '')
const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    window.__routeLogWorkers = 0
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        if (String(url).includes('route-log-worker')) window.__routeLogWorkers++
        super(url, options)
      }
    }
  })
  await page.goto(`${base}/pair/demo`)
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  let release
  const held = new Promise((resolve) => {
    release = resolve
  })
  let downloads = 0
  await page.route('**/demo/recordings/**/rlog.zst', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    downloads++
    await held
    await route.continue()
  })
  await page.goto(`${base}/1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC/00000001--0d3e0d3e0d`)
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Loading CAN messages' }).waitFor()
  assert.equal(await page.locator('.route-can-message-scroll').getAttribute('aria-busy'), 'true')
  const start = Date.now()
  release()
  await page.locator('.route-can-message').first().waitFor()
  const coldMs = Date.now() - start
  await page.locator('video').evaluate((video) => video.pause())
  await page.getByRole('status').filter({ hasText: 'Loading CAN messages' }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  const warm = Date.now()
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.locator('.route-can-message').first().waitFor({ timeout: 2000 })
  const warmMs = Date.now() - warm
  assert.equal(downloads, 1)

  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.getByRole('tab', { name: 'Graphs', exact: true }).click()
  await page.locator('.route-graphs path[stroke]').first().waitFor()
  const graphWorkers = await page.evaluate(() => window.__routeLogWorkers)
  assert.equal(graphWorkers, 1, 'CAN, graphs, and overlays must share one worker')
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.locator('.route-can-message').first().waitFor()
  const graphWarmStart = Date.now()
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.locator('.route-graphs path[stroke]').first().waitFor({ timeout: 2000 })
  const graphWarmMs = Date.now() - graphWarmStart
  assert.equal(await page.evaluate(() => window.__routeLogWorkers), graphWorkers, 'Remounting Graphs must not start another parser')
  assert.equal(downloads, 1, 'Cabana, overlays, and graphs must reuse one downloaded log')

  const timing = await page.evaluate(async (root) => {
    const { parseRouteLogData } = await import('/src/route-log-client.ts')
    const { readRouteLogData } = await import('/src/route-log-data.ts')
    const { LogReader } = await import(`/@fs${root}/src/log-reader/index.ts`)
    const bytes = new Uint8Array(await (await fetch('/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst')).arrayBuffer())
    const start = performance.now()
    const actual = await parseRouteLogData(bytes, new AbortController().signal, 0, true)
    const workerMs = performance.now() - start
    async function* referenceEvents() {
      for await (const event of LogReader(new Blob([bytes]).stream())) {
        if (event.Can) {
          yield { LogMonoTime: event.LogMonoTime, Valid: event.Valid, Can: event.Can.map((frame) => ({ Address: frame.Address, Src: frame.Src, Dat: Uint8Array.from(atob(frame.Dat), (byte) => byte.charCodeAt(0)) })) }
        } else yield event
      }
    }
    const referenceStart = performance.now()
    const reference = await readRouteLogData(referenceEvents(), 0, true)
    const { counts: _counts, samples: _samples, ...playback } = reference.log
    const { counts: _filteredCounts, samples: _filteredSamples, ...filtered } = actual.log
    return {
      workerMs,
      referenceMs: performance.now() - referenceStart,
      count: actual.can.count,
      identical: JSON.stringify(actual.can) === JSON.stringify(reference.can) && JSON.stringify(actual.insights) === JSON.stringify(reference.insights) && JSON.stringify(filtered) === JSON.stringify(playback),
    }
  }, root)
  assert.equal(timing.identical, true, 'One-pass decoding must preserve every CAN frame, graph measurement, overlay and timestamp')

  // Use real browser CacheStorage, then recreate the page to discard all memory caches.
  await page.evaluate(async (root) => {
    const { encryptedLogCache } = await import(`/@fs${root}/src/storage/encrypted-log-cache.ts`)
    const { sha256Base64Url } = await import(`/@fs${root}/src/storage/crypto.ts`)
    const bytes = new Uint8Array([101, 53, 172, 91])
    await encryptedLogCache.read('browser-cache-check', await sha256Base64Url(bytes), async () => bytes)
  }, root)
  await page.reload()
  const persisted = await page.evaluate(async (root) => {
    const { encryptedLogCache } = await import(`/@fs${root}/src/storage/encrypted-log-cache.ts`)
    const { sha256Base64Url } = await import(`/@fs${root}/src/storage/crypto.ts`)
    const checksum = await sha256Base64Url(new Uint8Array([101, 53, 172, 91]))
    return [
      ...(await encryptedLogCache.read('browser-cache-check', checksum, async () => {
        throw new Error('Cache miss after page reload')
      })),
    ]
  }, root)
  assert.deepEqual(persisted, [101, 53, 172, 91])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ coldMs, warmMs, graphWarmMs, ...timing }))
  console.log('PASS: visible loading state, warm CAN and graph cache reuse, one shared worker for all three views, parser parity, persistent ciphertext cache, clean browser console')
} finally {
  await browser.close()
}
