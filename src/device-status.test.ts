import { describe, expect, test } from 'bun:test'
import { getDeviceNotices, getDeviceStatus, getHomeVehicleStatus, softwareUpdateProgress } from './device-status.ts'

const liveState = (services: Record<string, unknown>) => ({ ts: 100, services })

describe('GPU notices', () => {
  const input = (gpu: string, offroadAlerts: { key: string; text: string; severity: number }[] = []) => ({
    connected: true,
    now: 100_000,
    software: {},
    liveState: { ...liveState({ deviceState: { started: true } }), gpu, offroadAlerts },
  })

  test('keeps firmware and hardware faults visible during ignition', () => {
    const alert = { key: 'Offroad_ChestnutBadFirmware', text: 'Update GPU firmware', severity: 0 }
    const state = input('failed', [alert, { key: 'Offroad_ConnectivityNeeded', text: 'Connect to internet', severity: 0 }])
    expect(getDeviceNotices(state)).toMatchObject([{ id: alert.key, detail: alert.text }])
    expect(getDeviceNotices({ ...state, now: 106_000 })).toEqual([])
  })

  test.each(['failed', 'uncompiled'])('explains %s when the device has no detailed alert', (gpu) => {
    expect(getDeviceNotices(input(gpu))).toMatchObject([{ id: 'gpu', tone: 'warning' }])
  })

  test.each(['active', 'ready', 'loading', 'unknown', 'disconnected'])('%s is not a fault by itself', (gpu) => {
    expect(getDeviceNotices(input(gpu))).toEqual([])
  })

  test('does not duplicate a current big-model alert or retain a cleared alert', () => {
    const state = input('failed')
    const services = state.liveState.services as Record<string, any>
    services.selfdriveState = { alertType: 'bigModelFailed/warning', alertText1: 'Big model failed', alertSize: 'mid' }
    expect(getDeviceNotices(state)).toMatchObject([{ id: 'driving-alert' }])
    services.selfdriveState.alertSize = 'none'
    expect(getDeviceNotices(state)).toMatchObject([{ id: 'gpu' }])
  })
})

describe('driver monitoring notices', () => {
  const input = (monitoring: Record<string, unknown>, services: Record<string, unknown> = {}) => ({
    connected: true,
    now: 100_000,
    software: {},
    liveState: liveState({ deviceState: { started: true }, driverMonitoringState: monitoring, ...services }),
  })

  test.each([1, 5, 15, 30])('shows the device lockout of %i minutes without an engagement attempt', (minutes) => {
    const state = input({ lockout: true, lockoutMinutesRemaining: minutes }, { onroadEvents: [{ name: 'tooDistracted', noEntry: true }] })
    const expected = [{ id: 'driver-lockout', label: 'Too distracted', detail: `${minutes} minute${minutes === 1 ? '' : 's'} left`, tone: 'warning' as const }]
    expect(getDeviceNotices(state)).toEqual(expected)
    // The app must not advance a device-owned timer between samples.
    expect(getDeviceNotices({ ...state, now: 104_999 })).toEqual(expected)
  })

  test('does not repeat the lockout notice for a refused engagement', () => {
    const state = input(
      { lockout: true, lockoutMinutesRemaining: 5 },
      {
        selfdriveState: { alertType: 'tooDistracted/noEntry', alertSize: 'mid', alertStatus: 'normal', alertText1: 'Too Distracted', alertText2: '5 minutes Left' },
        onroadEvents: [{ name: 'tooDistracted', noEntry: true }],
      },
    )
    expect(getDeviceNotices(state)).toEqual([{ id: 'driver-lockout', label: 'Too distracted', detail: '5 minutes left', tone: 'warning' }])
  })

  test('lockout clears with device state, disconnection, stale data or ignition off', () => {
    expect(getDeviceNotices(input({ lockout: false, lockoutMinutesRemaining: 5 }))).toEqual([])
    expect(getDeviceNotices(input({ alwaysOnLockout: true, lockout: false }))).toEqual([])
    expect(getDeviceNotices(input({}))).toEqual([])
    const state = input({ lockout: true, lockoutMinutesRemaining: 1 })
    expect(getDeviceNotices({ ...state, connected: false })).toEqual([])
    expect(getDeviceNotices({ ...state, now: 105_000 })).toEqual([])
    expect(getDeviceNotices(input({ lockout: true, lockoutMinutesRemaining: 1 }, { deviceState: { started: false } }))).toEqual([])
  })

  test('does not invent a duration when device minutes are missing or invalid', () => {
    for (const minutes of [undefined, 0, -1, 1.5, NaN]) {
      expect(getDeviceNotices(input({ lockout: true, lockoutMinutesRemaining: minutes }))[0]?.detail).toBe('Wait for the lockout to end')
    }
  })

  test.each(['driverDistracted', 'driverUnresponsive'])('shows orange then red alerts for %s', (event) => {
    for (const [stage, status] of [
      [1, 'normal'],
      [2, 'userPrompt'],
      [3, 'critical'],
    ] as const) {
      const state = input(
        { lockout: false },
        {
          selfdriveState: { alertType: `${event}${stage}/permanent`, alertSize: 'mid', alertStatus: status, alertText1: stage === 3 ? 'DISENGAGE IMMEDIATELY' : 'Pay Attention' },
        },
      )
      expect(getDeviceNotices(state)).toMatchObject([{ id: 'driving-alert', tone: stage === 3 ? 'error' : 'warning' }])
    }
  })

  test('lockout does not hide a critical alert or a process failure', () => {
    const state = input(
      { lockout: true, lockoutMinutesRemaining: 1 },
      {
        selfdriveState: { alertType: 'driverDistracted3/permanent', alertSize: 'full', alertStatus: 'critical', alertText1: 'DISENGAGE IMMEDIATELY' },
        managerState: { processes: [{ name: 'camerad', shouldBeRunning: true, running: false }] },
      },
    )
    expect(getDeviceNotices(state)).toMatchObject([
      { id: 'driving-alert', tone: 'error' },
      { id: 'processes', tone: 'error' },
      { id: 'driver-lockout', tone: 'warning' },
    ])
  })
})

describe('home vehicle readings', () => {
  const input = () => ({
    connected: true,
    now: 100_000,
    software: {},
    liveState: {
      receivedAt: 100_000,
      params: { IsMetric: true as boolean | string },
      services: { deviceState: { started: true }, selfdriveState: { enabled: false }, carState: { canValid: true, vEgo: 20, vEgoCluster: 21, gearShifter: 'drive' } },
    },
  })

  test('uses cluster speed, selected units and the reported gear', () => {
    const state = input()
    expect(getHomeVehicleStatus(state)).toEqual({ speed: 76, unit: 'km/h', gear: ['D', 'Drive'] })
    state.liveState.params.IsMetric = '0'
    state.liveState.services.carState.gearShifter = 'reverse'
    expect(getHomeVehicleStatus(state)).toEqual({ speed: 47, unit: 'mph', gear: ['R', 'Reverse'] })
    state.liveState.services.carState.vEgoCluster = 0
    expect(getHomeVehicleStatus(state)?.speed).toBe(45)
    state.liveState.services.carState.vEgo = 0
    state.liveState.services.carState.gearShifter = 'park'
    expect(getHomeVehicleStatus(state)).toEqual({ speed: 0, unit: 'mph', gear: ['P', 'Park'] })
  })

  test('cruise set speed requires engagement, respects units and hides unset values', () => {
    const state = input()
    Object.assign(state.liveState.services.carState, { vCruiseCluster: 100 })
    expect(getHomeVehicleStatus(state)?.cruise).toBeUndefined()
    state.liveState.services.selfdriveState.enabled = true
    expect(getHomeVehicleStatus(state)?.cruise).toBe(100)
    state.liveState.params.IsMetric = false
    expect(getHomeVehicleStatus(state)?.cruise).toBe(62)
    for (const invalid of [0, 255, NaN, Infinity]) {
      Object.assign(state.liveState.services.carState, { vCruiseCluster: invalid })
      expect(getHomeVehicleStatus(state)?.cruise).toBeUndefined()
    }
  })

  test('shows zero while parked and hides unavailable readings', () => {
    const state = input()
    expect(getHomeVehicleStatus({ ...state, connected: false })).toBeUndefined()
    expect(getHomeVehicleStatus({ ...state, now: 105_000 })).toBeUndefined()
    state.liveState.services.deviceState.started = false
    expect(getHomeVehicleStatus(state)?.speed).toBe(0)
    expect(getHomeVehicleStatus(state)?.cruise).toBeUndefined()
    state.liveState.services.deviceState.started = true
    state.liveState.services.carState.canValid = false
    expect(getHomeVehicleStatus(state)).toBeUndefined()
  })

  test('does not invent speed or gear for missing or invalid fields', () => {
    const state = input()
    state.liveState.services.carState.vEgo = Number.NaN
    state.liveState.services.carState.vEgoCluster = Number.POSITIVE_INFINITY
    state.liveState.services.carState.gearShifter = 'unknown'
    expect(getHomeVehicleStatus(state)).toBeUndefined()
    delete (state.liveState.services as Partial<typeof state.liveState.services>).carState
    expect(getHomeVehicleStatus(state)).toBeUndefined()
  })
})

describe('device status', () => {
  test('offline update failures do not obscure real driving faults', () => {
    const input = {
      connected: true,
      now: 100_000,
      software: { UpdateFailedCount: 5, LastUpdateException: 'fatal: Could not resolve host: github.com' },
      liveState: liveState({ deviceState: { started: true }, selfdriveState: { alertText1: 'System Overheated', alertText2: '', alertSize: 'small', alertStatus: 'normal' } }),
    }
    expect(getDeviceNotices(input)).toEqual([{ id: 'driving-alert', label: 'Attention needed', detail: 'System Overheated', tone: 'warning' }])
    const offroad = { ...input, liveState: { ...liveState({ deviceState: { started: false } }), offroadAlerts: [{ key: 'Offroad_UpdateFailed', text: 'Update failed', severity: 1 }] } }
    expect(getDeviceNotices(offroad)).toEqual([])
    expect(getDeviceNotices({ ...offroad, software: { ...input.software, LastUpdateException: 'Signature verification failed' } })).toMatchObject([{ id: 'Offroad_UpdateFailed', tone: 'error' }])
    expect(getDeviceNotices({ ...input, software: { ...input.software, LastUpdateException: 'No space left on device' } })).toEqual([{ id: 'driving-alert', label: 'Attention needed', detail: 'System Overheated', tone: 'warning' }])
  })

  test('keeps routine update failures in Software until the device raises an offroad alert', () => {
    const input = {
      connected: true,
      now: 100_000,
      software: { UpdateFailedCount: 4, LastUpdateException: 'fatal: remote error: upload-pack: not our ref' },
      liveState: liveState({ deviceState: { started: false } }),
    }
    expect(getDeviceNotices(input)).toEqual([])
    expect(getDeviceNotices({ ...input, liveState: { ...input.liveState, offroadAlerts: [{ key: 'Offroad_UpdateFailed', text: 'Update failed', severity: 1 }] } })).toMatchObject([
      { id: 'Offroad_UpdateFailed', tone: 'error', section: 'software' },
    ])
  })

  test('keeps vamOS progress in Software without replacing device status', () => {
    const software = {
      UpdaterState: 'downloading...',
      VamosUpdate: { state: 'writing', phase: 'verifying', image: 'system', progress: 73 },
    }
    expect(softwareUpdateProgress(software)).toBe(73)
    expect(
      getDeviceStatus({
        connected: true,
        liveState: liveState({ managerState: { processes: [] } }),
        software,
        now: 100_000,
      }),
    ).toEqual({
      label: 'Offroad',
      detail: 'Device is ready',
      tone: 'neutral',
    })
  })

  test('does not report intentionally stopped processes as errors', () => {
    const status = getDeviceStatus({
      connected: true,
      liveState: liveState({
        deviceState: { started: false },
        managerState: { processes: [{ name: 'modeld', running: false, shouldBeRunning: false }] },
      }),
      software: {},
      now: 100_000,
    })
    expect(status.label).toBe('Offroad')
  })

  test('ignores stale committed vamOS progress during a later update', () => {
    const software = {
      UpdaterState: 'downloading...',
      UpdaterProgress: 30,
      VamosUpdate: { state: 'committed', phase: 'committed', progress: 100 },
    }
    const status = getDeviceStatus({
      connected: true,
      liveState: liveState({ managerState: { processes: [] } }),
      software,
      now: 100_000,
    })
    expect(softwareUpdateProgress(software)).toBe(30)
    expect(status.label).toBe('Offroad')
  })

  test('reports a required crashed process', () => {
    const status = getDeviceStatus({
      connected: true,
      liveState: liveState({
        managerState: { processes: [{ name: 'camerad', running: false, shouldBeRunning: true, exitCode: 1 }] },
      }),
      software: {},
      now: 100_000,
    })
    expect(status).toMatchObject({ label: 'Openpilot error', detail: 'camerad', tone: 'error' })
  })

  test('reports calibration progress', () => {
    const status = getDeviceStatus({
      connected: true,
      liveState: liveState({
        deviceState: { started: true },
        extrinsicsCalibration: { calStatus: 'uncalibrated', calPerc: 42 },
        managerState: { processes: [] },
      }),
      software: {},
      now: 100_000,
    })
    expect(status).toMatchObject({ label: 'Calibrating', detail: '42% complete', progress: 42 })
  })

  test('treats stale state as offline', () => {
    const status = getDeviceStatus({
      connected: true,
      liveState: liveState({ deviceState: { started: false } }),
      software: {},
      now: 106_000,
    })
    expect(status.label).toBe('Waiting for device')
  })

  test('keeps calibration and errors visible without routine update progress', () => {
    const input = {
      connected: true,
      liveState: {
        receivedAt: 100_000,
        services: { deviceState: { started: true }, selfdriveState: { alertStatus: 'critical', alertSize: 'full', alertText1: 'Take control' }, extrinsicsCalibration: { calStatus: 'uncalibrated', calPerc: 42 } },
      },
      software: { UpdaterState: 'downloading', UpdaterProgress: 19 },
      now: 100_001,
    }
    expect(getDeviceNotices(input)).toMatchObject([
      { id: 'driving-alert', tone: 'error' },
      { id: 'calibration', progress: 42 },
    ])
    expect(getDeviceNotices({ ...input, now: 99_500 })).toEqual(getDeviceNotices(input))
    expect(getDeviceNotices({ ...input, connected: false })).toEqual([])
    expect(getDeviceNotices({ ...input, now: 106_000 })).toEqual([])
  })

  test('uses active offroad alerts and drops retained driving alerts after ignition turns off', () => {
    const input = {
      connected: true,
      liveState: {
        receivedAt: 100_000,
        services: { deviceState: { started: false }, selfdriveState: { alertText1: 'GPU disconnected', alertStatus: 'critical' }, onroadEvents: [{ name: 'chestnutLost', noEntry: true }] },
        offroadAlerts: [{ key: 'Offroad_TemperatureTooHigh', text: 'Cooling down: 85°C', severity: 0 }],
      },
      software: {},
      now: 100_001,
    }
    expect(getDeviceNotices(input)).toMatchObject([{ id: 'Offroad_TemperatureTooHigh', detail: 'Cooling down: 85°C' }])
    expect(getDeviceNotices({ ...input, liveState: { ...input.liveState, offroadAlerts: [] } })).toEqual([])
  })

  test('shows only the alert openpilot shows, not raw onroad events', () => {
    const events: Record<string, unknown>[] = [
      { name: 'wrongCarMode', noEntry: true, userDisable: true },
      { name: 'preEnableStandstill', preEnable: true },
      { name: 'pcmDisable', userDisable: true },
    ]
    const input = {
      connected: true,
      now: 100_000,
      software: {},
      liveState: liveState({
        deviceState: { started: true },
        selfdriveState: { enabled: false, alertText1: '', alertText2: '', alertSize: 'none' },
        onroadEvents: events,
      }),
    }
    expect(getDeviceNotices(input)).toEqual([])

    events.push({ name: 'wrongGear', noEntry: true, softDisable: true }, { name: 'overheat', noEntry: true, permanent: true })
    expect(getDeviceNotices(input)).toEqual([])

    input.liveState.services.selfdriveState = { alertText1: 'openpilot Unavailable', alertText2: 'Enable Adaptive Cruise', alertSize: 'mid' }
    expect(getDeviceNotices(input)).toMatchObject([{ id: 'driving-alert', detail: 'openpilot Unavailable: Enable Adaptive Cruise' }])
  })
})
