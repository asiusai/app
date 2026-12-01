import { expect, test } from 'bun:test'
import { routeOverlayFrame } from './route-overlay-frame.ts'
import type { RouteLog } from './route-log.ts'
import type { RouteSummary } from './storage/schema.ts'

const summary = { events: [{ start: 60, end: 62, state: 'alert', alert: 'Summary warning', severity: 'warning' }] } as RouteSummary
const log = {
  source: 'qlog',
  origins: { road: 100, wideRoad: 101 },
  frames: [
    { time: 100.5, speed: 42, alert: 'Log warning' },
    { time: 101.5, speed: 84, alert: 'Full log warning' },
  ],
} as RouteLog

test('playback and export use segment-relative telemetry and summary alerts for qlog', () => {
  expect(routeOverlayFrame(log, 'road', 60.5, summary)).toMatchObject({ speed: 42, alert: 'Summary warning', alertSeverity: 'warning' })
  expect(routeOverlayFrame(log, 'wideRoad', 60.5, summary)).toMatchObject({ speed: 84, alert: 'Summary warning' })
})

test('rlog owns all overlay telemetry and alerts', () => {
  expect(routeOverlayFrame({ ...log, source: 'rlog' }, 'wideRoad', 60.5, summary)).toMatchObject({ speed: 84, alert: 'Full log warning' })
})

test('summary alerts do not invent telemetry while logs load or samples are stale', () => {
  expect(routeOverlayFrame(undefined, 'road', 60.5, summary)).toMatchObject({ alert: 'Summary warning' })
  expect(routeOverlayFrame(undefined, 'road', 60.5, summary)?.speed).toBeUndefined()
  expect(routeOverlayFrame(log, 'road', 65, summary)?.speed).toBeUndefined()
})
