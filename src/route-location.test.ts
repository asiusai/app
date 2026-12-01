import { expect, test } from 'bun:test'
import { parseRouteLocation, routePath } from './route-location.ts'
import { clipBounds } from './route-timeline.tsx'

test('route URLs preserve optional start/end and ignore app sections', () => {
  expect(routePath('device', '00000010--abc')).toBe('/device/00000010--abc')
  expect(routePath('device', 'route-one', { start: 12.5, end: 64.2 })).toBe('/device/route-one/13/64')
  expect(routePath('device', 'route-one', { start: 862.72, end: 4960 })).toBe('/device/route-one/863/4960')
  expect(routePath('device', 'route-one', { start: 12.6, end: 13.2 })).toBe('/device/route-one/13/14')
  expect(routePath('device', 'route-one', { start: 0.2 })).toBe('/device/route-one')
  expect(parseRouteLocation('/device/route-one/12.5/64')).toEqual({ owner: 'device', id: 'route-one', start: 12.5, end: 64 })
  for (const section of ['routes', 'network', 'software', 'params', 'settings', 'access-scan', 'access-qr']) expect(parseRouteLocation(`/device/${section}`)).toBeUndefined()
  expect(parseRouteLocation('/pair/demo')).toBeUndefined()
  expect(parseRouteLocation('/device/route-one/10/5')?.end).toBeUndefined()
  expect(parseRouteLocation('/device/route-one/NaN/Infinity')?.start).toBeUndefined()
})

test('clip bounds handle missing first segments and camera duration differences', () => {
  expect(clipBounds({ start: 10, end: 70 }, 60, 50)).toEqual({ start: 60, end: 70 })
  expect(clipBounds({ start: 65, end: 500 }, 60, 50)).toEqual({ start: 65, end: 110 })
  expect(clipBounds({}, 60, 50)).toEqual({ start: 60, end: 110 })
})
