import { expect, test } from 'bun:test'
import { journeyPosition, routeJourney } from './route-journey.ts'
import { inspectRouteLog, type RouteLog } from './route-log.ts'

async function* events(values: unknown[]) {
  yield* values
}
const ns = (seconds: number) => String(Math.round(seconds * 1e9))
const empty = (): RouteLog => ({ frames: [], gps: [], telemetry: [], origins: { road: 100 }, counts: {}, samples: {}, truncated: false })

test('qlog preview encoder timestamps anchor GPS and engagement without model messages', async () => {
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(100.5), QRoadEncodeIdx: { TimestampEof: ns(100.5), SegmentId: 10 } },
      { LogMonoTime: ns(100.6), CarState: { VEgo: 10 } },
      { LogMonoTime: ns(100.6), SelfdriveState: { Enabled: true, State: 2 } },
      { LogMonoTime: ns(100.7), GpsLocation: { HasFix: true, Latitude: 59.43, Longitude: 24.75, HorizontalAccuracy: 3 } },
      { LogMonoTime: ns(101.1), CarState: { VEgo: 10 } },
    ]),
    undefined,
    true,
  )
  expect(log.origins.road).toBe(100)
  expect(log.frames).toHaveLength(0)
  const data = routeJourney(new Map([[2, log]]), 120, 3)
  expect(data.gps[0].time).toBeCloseTo(0.7)
  expect(data.engaged).toBe(1)
  expect(data.meters).toBeCloseTo(5)
})

test('invalid fixes, invalid coordinates and poor accuracy never appear on the route map', async () => {
  const fix = { HasFix: true, Latitude: 59.43, Longitude: 24.75, HorizontalAccuracy: 3 }
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(100), GpsLocation: fix },
      { LogMonoTime: ns(101), GpsLocation: { ...fix, HasFix: false, Flags: 1 } },
      { LogMonoTime: ns(102), GpsLocation: { ...fix, Latitude: 91 } },
      { LogMonoTime: ns(103), GpsLocation: { ...fix, Longitude: NaN } },
      { LogMonoTime: ns(104), GpsLocation: { ...fix, HorizontalAccuracy: 150 } },
      { LogMonoTime: ns(105), Valid: false, GpsLocation: fix },
    ]),
  )
  expect(log.gps).toHaveLength(1)
})

test('a missing car or engagement stream cannot silently reuse old telemetry', async () => {
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(100), CarState: { VEgo: 20 } },
      { LogMonoTime: ns(100), SelfdriveState: { Enabled: true, State: 2 } },
      { LogMonoTime: ns(104), SelfdriveState: { Enabled: true, State: 2 } },
      { LogMonoTime: ns(110), CarState: { VEgo: 20 } },
    ]),
    undefined,
    true,
  )
  expect(log.telemetry.find((sample) => sample.time === 104)?.speed).toBeUndefined()
  expect(log.telemetry.find((sample) => sample.time === 110)?.enabled).toBeUndefined()
})

test('statistics clip to the playable section and do not count missing log minutes', () => {
  const a = empty()
  a.telemetry = [0, 1, 2].map((time) => ({ time: 100 + time, speed: 36, enabled: true }))
  const b = empty()
  b.origins.road = 220
  b.telemetry = [0, 1, 2].map((time) => ({ time: 220 + time, speed: 36, enabled: false }))
  const data = routeJourney(
    new Map([
      [0, a],
      [2, b],
    ]),
    0,
    121,
  )
  expect(data.meters).toBeCloseTo(30)
  expect(data.stateSeconds).toBe(3)
  expect(data.engaged).toBeCloseTo(2 / 3)
  expect(data.intervals).toEqual([
    { start: 0, end: 2, state: 'engaged', alert: undefined },
    { start: 120, end: 121, state: 'disengaged', alert: undefined },
  ])
})

test('GPS playhead interpolates nearby fixes, disappears across gaps, and separates implausible jumps', () => {
  const log = empty()
  log.gps = [
    { time: 100, latitude: 59, longitude: 24, accuracy: 3 },
    { time: 101, latitude: 59.0001, longitude: 24.0001, accuracy: 3 },
    { time: 110, latitude: 60, longitude: 25, accuracy: 3 },
  ]
  const data = routeJourney(new Map([[0, log]]), 0, 12)
  expect(data.paths.map((path) => path.length)).toEqual([2, 1])
  expect(journeyPosition(data.gps, 0.5)?.latitude).toBeCloseTo(59.00005, 6)
  expect(journeyPosition(data.gps, 6)).toBeUndefined()
  expect(journeyPosition(data.gps, -1)).toBeUndefined()
  expect(routeJourney(new Map([[0, { ...log, origins: {} }]]), 0, 12).gps).toEqual([])
})

test('summary provides fixed timeline and totals without any segment logs', async () => {
  const { summaryJourney, summaryAlert } = await import('./route-journey.ts')
  const summary = {
    version: 1 as const,
    routeId: '00000001--1234567890',
    status: 'complete' as const,
    startTime: null,
    durationSeconds: 180,
    distanceMeters: 1500,
    engagedSeconds: 90,
    coords: [
      [60, 58, 26],
      [61, 58.0001, 26],
      [70, 58.001, 26],
    ] as [number, number, number][],
    events: [{ start: 60, end: 65, state: 'alert' as const, alert: 'Take control', severity: 'critical' as const }],
  }
  const journey = summaryJourney(summary, 60)
  expect(journey.meters).toBe(1500)
  expect(journey.engaged).toBe(0.5)
  expect(journey.intervals[0].start).toBe(0)
  expect(journey.paths).toHaveLength(2)
  expect(summaryAlert(summary, 62)?.alert).toBe('Take control')
  expect(summaryAlert(summary, 65)).toBeUndefined()
})
