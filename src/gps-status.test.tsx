import { expect, test } from 'bun:test'
import { gpsConnection } from './gps-status.ts'

test('GPS connection does not require a position fix or a generic USB connection', () => {
  const receiver = { connected: true, hasFix: false, sampleMonoTime: 20 }
  expect(gpsConnection({ gpsLocationExternal: receiver }, 20)).toBe('no-fix')
  expect(gpsConnection({ gpsLocation: { ...receiver, hasFix: true, horizontalAccuracy: 10 } }, 20)).toBe('good')
  expect(gpsConnection({ gpsLocation: { ...receiver, hasFix: true, horizontalAccuracy: 11 } }, 20)).toBe('weak')
  expect(gpsConnection({ gpsLocation: { ...receiver, hasFix: true } }, 20)).toBe('weak')
  expect(gpsConnection({ deviceState: { usbState: { connected: true } } }, 20)).toBe('disconnected')
  expect(gpsConnection({ gpsLocationExternal: { ...receiver, connected: false } }, 20)).toBe('disconnected')
  expect(gpsConnection({ gpsLocationExternal: receiver }, 22)).toBe('disconnected')
  expect(gpsConnection({ gpsLocationExternal: receiver }, 19)).toBe('disconnected')
  expect(gpsConnection({ gpsLocationExternal: receiver })).toBe('disconnected')
})
