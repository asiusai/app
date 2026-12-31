import { expect, test } from 'bun:test'
import { LogReader } from './log-reader/index.ts'
import type { RouteBrowserFile } from './route-files.tsx'
import { RouteLogCache } from './route-log-cache.ts'
import { readRouteLogBuffer, readRouteLogData, type RouteLogData } from './route-log-data.ts'
import { routeLogEvents } from './route-log-events.ts'
import { getRouteLogCache } from './route-log-loader.ts'
import { demoPublicFiles } from './demo/public-files.ts'

// Full-reader reference keeps all services and converts its base64 CAN payloads.
async function* referenceEvents(stream: ReadableStream<Uint8Array>) {
  for await (const event of LogReader(stream)) {
    if (event.Can) {
      yield { LogMonoTime: event.LogMonoTime, Valid: event.Valid, Can: event.Can.map((frame: any) => ({ Address: frame.Address, Src: frame.Src, Dat: Uint8Array.from(atob(frame.Dat), (byte) => byte.charCodeAt(0)) })) }
    } else yield event
  }
}

const file = (segment = 0): RouteBrowserFile => ({ path: `routes/test/${segment}/rlog.zst`, name: 'rlog.zst', segment, size: 20 })
const signal = new AbortController().signal
const data = (segment = 0): RouteLogData => ({
  log: { frames: [], gps: [], telemetry: [], origins: {}, counts: {}, samples: {}, truncated: false },
  insights: { segment, series: {}, truncated: false },
  can: { messages: [], count: 1 },
})

test('CAN, overlay and graphs share in-flight parsing and cancel independently', async () => {
  let calls = 0
  let resolve!: (value: RouteLogData) => void
  let readSignal!: AbortSignal
  const cache = new RouteLogCache(async (_file, signal) => {
    calls++
    readSignal = signal
    return new Promise<RouteLogData>((done) => {
      resolve = done
    })
  })
  const overlay = new AbortController()
  const first = cache.load(file(), overlay.signal, 'log').catch((error) => error)
  const graphs = cache.load(file(), signal, 'insights')
  const can = cache.load(file(), signal, 'can')
  overlay.abort()
  await first
  expect(readSignal.aborted).toBe(false)
  const result = data()
  resolve(result)
  expect(await graphs).toBe(result.insights)
  expect(await can).toBe(result.can)
  expect(await cache.load(file(), signal, 'log')).toBe(result.log)
  expect(await cache.load(file(), signal, 'insights')).toBe(result.insights)
  expect(calls).toBe(1)
})

test('the last cancelled consumer stops parsing, and failed requests can retry', async () => {
  let attempts = 0
  let stopped = false
  const cache = new RouteLogCache(async (_file, signal) => {
    if (++attempts > 1) return data()
    return new Promise<RouteLogData>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        stopped = true
        reject(signal.reason)
      })
    })
  })
  const abort = new AbortController()
  const request = cache.load(file(), abort.signal, 'log').catch((error) => error)
  abort.abort()
  await request
  await Promise.resolve()
  expect(stopped).toBe(true)
  expect(await cache.load(file(), signal, 'insights')).toMatchObject({ segment: 0 })
  expect(attempts).toBe(2)
})

test('compact graphs survive overlay eviction and changed file revisions invalidate both', async () => {
  let calls = 0
  const cache = new RouteLogCache(async (file) => {
    calls++
    return data(file.segment)
  })
  for (let segment = 0; segment < 7; segment++) await cache.load(file(segment), signal, 'log')
  await cache.load(file(), signal, 'insights')
  expect(calls).toBe(7)
  await cache.load(file(), signal, 'log')
  expect(calls).toBe(8)
  await cache.load({ ...file(), size: 21 }, signal, 'insights')
  expect(calls).toBe(9)
})

test('one pass over a real log produces both calibrated overlays and aligned graph samples', async () => {
  let passes = 0
  const source = {
    async *[Symbol.asyncIterator]() {
      passes++
      yield* routeLogEvents(new Blob([await demoPublicFiles.bytes('0/rlog.zst')]).stream())
    },
  }
  const result = await readRouteLogData(source, 0, true)
  expect(passes).toBe(1)
  expect(result.log.frames.some((frame) => frame.model && frame.calibration)).toBe(true)
  expect(result.insights.series.speed[0][0]).toBeLessThan(1)
  expect(result.insights.series.speed.at(-1)![0]).toBeGreaterThan(10)
  expect(result.insights.truncated).toBe(false)
  expect(result.can?.count).toBe(443809)
  expect(JSON.stringify(result.insights).length).toBeLessThan(600000)
}, 30000)

test('playback projection preserves graphs, overlays, GPS and timing from the full reader', async () => {
  const rlog = await demoPublicFiles.bytes('0/rlog.zst')
  const stream = () => new Blob([rlog]).stream()
  for (const full of [true, false]) {
    const reference = await readRouteLogData(referenceEvents(stream()), 0, full)
    const projected = await readRouteLogData(routeLogEvents(stream()), 0, full)
    expect(projected.insights).toEqual(reference.insights)
    expect(projected.can).toEqual(reference.can)
    const { counts: _counts, samples: _samples, ...playback } = reference.log
    const { counts: _projectedCounts, samples: _projectedSamples, ...filtered } = projected.log
    expect(filtered).toEqual(playback)
    const buffered = await readRouteLogBuffer(rlog, 0, full)
    expect(buffered).toEqual(projected)
  }
}, 120000)

test('graph caches survive loader recreation only within the same authorization and demo mode', () => {
  const read = async () => new Uint8Array()
  expect(getRouteLogCache(read)).toBe(getRouteLogCache(read))
  expect(getRouteLogCache(async () => new Uint8Array())).not.toBe(getRouteLogCache(read))
})

test('graph memory is bounded and evicted segments can reload', async () => {
  let calls = 0
  const cache = new RouteLogCache(async (file) => {
    calls++
    const result = data(file.segment)
    result.insights.series.fanSpeed = Array.from({ length: 260000 }, (_, index) => [index, 1000])
    return result
  })
  for (let segment = 0; segment < 4; segment++) await cache.load(file(segment), signal, 'insights')
  expect(cache.get(file(), 'insights')).toBeUndefined()
  expect(cache.get(file(1), 'insights')?.segment).toBe(1)
  expect((await cache.load(file(), signal, 'insights')).segment).toBe(0)
  expect(calls).toBe(5) // All products share eviction of this file revision.
})

test('all views reuse both neighbors without another download or parse', async () => {
  let reads = 0
  const cache = new RouteLogCache(async (file) => {
    reads++
    return { ...data(file.segment), can: { messages: [], count: 500000 } }
  })
  const current = await cache.load(file(1), signal, 'log')
  await cache.load(file(2), signal, 'can')
  await cache.load(file(0), signal, 'can')
  for (const segment of [1, 2, 0]) {
    expect(cache.get(file(segment), 'can')?.count).toBe(500000)
    await cache.load(file(segment), signal, 'insights')
  }
  expect(await cache.load(file(1), signal, 'log')).toBe(current)
  expect(reads).toBe(3)
})

test('graph-only reads preserve recently viewed detail data and enforce the shared detail limit', async () => {
  const cache = new RouteLogCache(async (file) => data(file.segment))
  const current = await cache.load(file(0), signal, 'log')
  for (let segment = 1; segment < 130; segment++) await cache.load(file(segment), signal, 'insights')
  expect(cache.get(file(0), 'log')).toBe(current)
  expect(cache.get(file(1), 'can')).toBeUndefined()
  expect(cache.get(file(1), 'insights')).toBeUndefined()
  expect(cache.get(file(100), 'insights')?.segment).toBe(100)
  expect([0, 127, 128, 129].filter((segment) => cache.get(file(segment), 'can'))).toHaveLength(3)
})

test('a preload can become the active CAN view without restarting the parser', async () => {
  let finish!: (value: RouteLogData) => void
  let parsing!: AbortSignal
  const cache = new RouteLogCache(async (_file, signal) => {
    parsing = signal
    return new Promise<RouteLogData>((resolve) => {
      finish = resolve
    })
  })
  const preload = new AbortController()
  const pending = cache.load(file(1), preload.signal, 'log').catch((error) => error)
  preload.abort()
  const active = cache.load(file(1), signal, 'can')
  await Promise.resolve()
  expect(parsing.aborted).toBe(false)
  const result = data(1)
  finish(result)
  expect(await active).toBe(result.can)
  expect((await pending).name).toBe('AbortError')
})

test('abandoned results never enter the shared cache', async () => {
  let finish!: (value: RouteLogData) => void
  const cache = new RouteLogCache(
    async () =>
      new Promise<RouteLogData>((resolve) => {
        finish = resolve
      }),
  )
  const controller = new AbortController()
  const pending = cache.load(file(), controller.signal, 'can')
  controller.abort()
  await expect(pending).rejects.toHaveProperty('name', 'AbortError')
  finish(data())
  await Promise.resolve()
  for (const part of ['log', 'insights', 'can'] as const) expect(cache.get(file(), part)).toBeUndefined()
})

test('shared loader rejects oversized files before downloading', async () => {
  const cache = getRouteLogCache(async () => {
    throw new Error('Unexpected download')
  })
  await expect(cache.load({ ...file(), size: 129 * 1024 * 1024 }, signal, 'can')).rejects.toThrow('128 MB')
})
