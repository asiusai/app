import { expect, test } from 'bun:test'
import { InCarStateBuffer, parseInCarFrame } from './in-car-stream.ts'

const frame = {
  type: 'inCarState',
  id: 1,
  state: { alert: null, services: {}, gpu: 'unknown', confidence: null, torque: null, camera: 'road', isMetric: true, alwaysOnDM: false, offroadAlerts: [] },
}

test('driving updates preserve monotonic request time and validate message identity', () => {
  expect(parseInCarFrame(frame, 1, 1234).requestedAt).toBe(1234)
  expect(() => parseInCarFrame(frame, 2, 1)).toThrow()
  expect(() => parseInCarFrame({ ...frame, type: 'other' }, 1, 1)).toThrow()
  expect(() => parseInCarFrame({ ...frame, state: { ...frame.state, services: { carState: { vEgo: null } } } }, 1, 1)).toThrow()
  expect(() => parseInCarFrame({ ...frame, state: { ...frame.state, services: { deviceState: { cpuTempC: Array(1000).fill(0) } } } }, 1, 1)).toThrow()
})

test('brief omitted services do not blink, expire without renewal, and explicit state changes apply immediately', () => {
  const buffer = new InCarStateBuffer()
  const services = { selfdriveState: { enabled: true }, driverMonitoringState: { activePolicy: 'vision', visionPolicyState: { faceDetected: true } } }
  buffer.update(parseInCarFrame({ ...frame, state: { ...frame.state, services } }, 1, 1000))
  expect(buffer.update(parseInCarFrame(frame, 1, 1200)).state.services).toEqual(services)
  expect(buffer.update(parseInCarFrame(frame, 1, 1400)).state.services).toEqual({})
  buffer.update(parseInCarFrame({ ...frame, state: { ...frame.state, services } }, 1, 1500))
  const stopped = { selfdriveState: { enabled: false }, driverMonitoringState: { activePolicy: 'none' } }
  expect(buffer.update(parseInCarFrame({ ...frame, state: { ...frame.state, services: stopped } }, 1, 1550)).state.services).toEqual(stopped)
})

test('driver lockout survives decoding and clears immediately on a new device update', () => {
  const buffer = new InCarStateBuffer()
  const update = (lockout: boolean, minutes: number, at: number) =>
    buffer.update(
      parseInCarFrame(
        {
          ...frame,
          state: { ...frame.state, services: { driverMonitoringState: { alertLevel: 'none', lockout, lockoutMinutesRemaining: minutes } } },
        },
        1,
        at,
      ),
    ).state.services.driverMonitoringState
  expect(update(true, 5, 1000)).toMatchObject({ lockout: true, lockoutMinutesRemaining: 5 })
  expect(update(true, 1, 1100)).toMatchObject({ lockout: true, lockoutMinutesRemaining: 1 })
  expect(update(false, 0, 1200)).toMatchObject({ lockout: false, lockoutMinutesRemaining: 0 })
})
