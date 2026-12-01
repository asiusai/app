import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { LiveStateTiming } from './live-state-timing.ts'
import { devicePosition } from '../navigation-api.ts'
import { NavigationMarkerMotion } from '../navigation-follow.ts'

beforeEach(() => setSystemTime(new Date('2026-11-28T12:00:00Z')))
afterEach(() => setSystemTime())

test('delayed web delivery consumes prediction time without depending on device clock offsets', () => {
  const timing = new LiveStateTiming()
  const wall = Date.now()
  expect(timing.receivedAt('device', 'boot', 100, 1000, wall)).toBe(wall)
  const receivedAt = timing.receivedAt('device', 'boot', 101, 3200, wall)
  expect(receivedAt).toBe(wall - 1200)
  const position = devicePosition({ gpsLocation: { hasFix: true, latitude: 0, longitude: 0, unixTimestampMillis: wall - 30000, sampleMonoTime: 100.8, speed: 10, bearingDeg: 0 } }, 101, receivedAt)!
  expect(position.ageMs).toBeCloseTo(1400, -1)
  const motion = new NavigationMarkerMotion()
  motion.moveTo({ ...position, heading: 0 }, 0)
  expect(motion.sample(0)!.latitude * 111320).toBeCloseTo(14, 0)
  expect(motion.moving(1200)).toBe(false)
  expect(timing.receivedAt('device', 'boot', 102, 3000, wall + 1000)).toBe(wall + 1000)
})

test('timing resets on reboot and separates devices; old queued positions expire', () => {
  const timing = new LiveStateTiming()
  const wall = Date.now()
  timing.receivedAt('a', 'boot', 100, 1000, wall)
  expect(timing.receivedAt('b', 'boot', 101, 15000, wall)).toBe(wall)
  const delayed = timing.receivedAt('a', 'boot', 101, 15000, wall)
  expect(delayed).toBe(wall - 13000)
  expect(devicePosition({ gpsLocation: { hasFix: true, latitude: 0, longitude: 0, unixTimestampMillis: wall, sampleMonoTime: 101 } }, 101, delayed)).toBeUndefined()
  expect(timing.receivedAt('a', 'reboot', 1, 16000, wall)).toBe(wall)
})
