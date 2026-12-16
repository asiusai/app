import { expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import type { AppClient } from './app-client.ts'
import type { RoutePreview } from './navigation-api.ts'
import { readDeviceRoute, readDevicePreview } from './navigation-route.ts'

const route: RoutePreview = {
  distance: 200,
  duration: 20,
  geometry: {
    coordinates: [
      [24, 59],
      [24.1, 59.1],
    ],
  },
  legs: [{ steps: [], annotation: { maxspeed: [{ speed: 50, unit: 'km/h' }] } }],
}
function fixture(corrupt = false) {
  const packed = gzipSync(JSON.stringify(route))
  const revision = createHash('sha256').update(packed).digest('hex')
  const calls: unknown[] = []
  const client = {
    callMethod: async (device: string, method: string, args: { revision: string; offset: number }) => {
      calls.push({ device, method, ...args })
      const bytes = packed.subarray(args.offset, args.offset + 30)
      return { revision, offset: args.offset, total: packed.length, chunk: bytes.toString('base64'), nextOffset: args.offset + bytes.length + (corrupt ? 1 : 0), done: args.offset + bytes.length === packed.length }
    },
  } as unknown as AppClient
  return { revision, client, calls }
}
test('Bluetooth and network readers obtain the same complete device route without Directions requests', async () => {
  const { client, revision, calls } = fixture()
  const signal = new AbortController().signal
  const a = await readDeviceRoute(client, 'device', revision, signal)
  const b = await readDeviceRoute(client, 'device', revision, signal)
  expect(a).toEqual(b)
  expect(a).toEqual(route)
  expect(calls.length).toBeGreaterThan(2)
  expect(calls.every((call: any) => call.method === 'getNavigationRoute')).toBe(true)
})
test('incomplete and cancelled transfers never become displayed routes', async () => {
  const { client, revision } = fixture(true)
  await expect(readDeviceRoute(client, 'device', revision, new AbortController().signal)).rejects.toThrow('Route changed')
  const abort = new AbortController()
  abort.abort()
  await expect(readDeviceRoute(client, 'device', revision, abort.signal)).rejects.toThrow()
})

test('preview transfers alternatives without starting navigation and rejects tampered data', async () => {
  const destination = { latitude: 59.1, longitude: 24.1, name: 'Home', address: 'Tallinn' }
  const packed = gzipSync(JSON.stringify({ routes: [route, { ...route, duration: 40 }] }))
  const revision = createHash('sha256').update(packed).digest('hex')
  const calls: string[] = []
  let corrupt = false
  const client = {
    callMethod: async (_device: string, method: string, args: any) => {
      calls.push(method)
      if (method === 'previewNavigation') {
        expect(args).toEqual(destination)
        return { revision: corrupt ? '0'.repeat(64) : revision, origin: { latitude: 59, longitude: 24 }, lastKnown: true }
      }
      expect(method).toBe('getNavigationRoute')
      expect(args.preview).toBe(true)
      return { revision: args.revision, offset: 0, total: packed.length, chunk: packed.toString('base64'), nextOffset: packed.length, done: true }
    },
  } as unknown as AppClient
  const result = await readDevicePreview(client, 'device', destination, new AbortController().signal)
  expect(result.routes).toHaveLength(2)
  expect(result.routes[1].duration).toBe(40)
  expect(calls).toEqual(['previewNavigation', 'getNavigationRoute'])
  corrupt = true
  await expect(readDevicePreview(client, 'device', destination, new AbortController().signal)).rejects.toThrow('integrity')
  calls.length = 0
  await expect(readDevicePreview(client, 'device', destination, AbortSignal.abort())).rejects.toThrow()
  expect(calls).toHaveLength(0)
})
