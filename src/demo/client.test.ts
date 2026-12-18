import { expect, spyOn, test } from 'bun:test'
import { WebAppClient as AppClient } from '../core/web-client.ts'
import { createDemoClient } from './client.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoPosition } from './recording.ts'

test('demo drives at once along the recorded drive and clears periodic warnings', async () => {
  let now = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => now)
  const client = createDemoClient(await AppClient.fromRandomKeys())
  const call = (method: string, params?: unknown) => client.callMethod(DEMO_DEVICE_PUBLIC_KEY, method, params)
  try {
    expect(await call('getMessage', { service: 'deviceState' })).toMatchObject({ deviceState: { started: true } })
    expect(await call('getParams', { names: ['IsOnroad', 'IsOffroad'] })).toMatchObject({ IsOnroad: true, IsOffroad: false })
    expect(await call('getParams', { names: ['IsMetric', 'UpdaterState'] })).toEqual({ IsMetric: true, UpdaterState: 'idle' })
    expect(await call('getParams', { names: [] })).toEqual({})
    expect(await call('getMessage', { service: 'carState' })).toMatchObject({ carState: { vEgo: demoPosition(0).speed, gearShifter: 'drive' } })
    now = 15000
    const { latitude, longitude, speed } = demoPosition(15)
    expect(await call('getMessage', { service: 'gpsLocation' })).toMatchObject({ gpsLocation: { latitude, longitude, speed } })
    expect(await call('getMessage', { service: 'carState' })).toMatchObject({ carState: { vEgo: speed } })
    for (const [time, text] of [
      [34999, ''],
      [35000, 'Pay attention'],
      [39000, ''],
      [95000, 'Pay attention'],
      [99000, ''],
    ] as const) {
      now = time
      expect(await call('getMessage', { service: 'selfdriveState' })).toMatchObject({ selfdriveState: { enabled: true, alertText1: text } })
    }
    expect(client.exportState().peers?.[DEMO_DEVICE_PUBLIC_KEY]).toBeUndefined()
  } finally {
    client.close()
    clock.mockRestore()
  }
})

test('demo sensors drift smoothly, uptime advances, and reconnecting does not restart the drive', async () => {
  let now = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => now)
  const wallClock = spyOn(Date, 'now').mockImplementation(() => 1_800_000_000_000 + now)
  const client = createDemoClient(await AppClient.fromRandomKeys())
  type Readings = {
    deviceState: { started: boolean; uptime: number; powerDrawW: number; cpuTempC: number[]; memoryUsagePercent: number }
    carState: { vEgo: number }
    peripheralState: { voltage: number; current: number }
    gpsLocation: { hasFix: boolean; unixTimestampMillis: number; horizontalAccuracy: number }
  }
  const message = async <K extends keyof Readings>(service: K) => ((await client.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'getMessage', { service })) as Pick<Readings, K>)[service]
  try {
    // Accuracy is the recorded GPS accuracy, in centimetres here.
    const samples: { speed: number; power: string; voltage: string; temperature: number; ram: number; accuracy: number }[] = []
    for (let second = 0; second <= 120; second++) {
      now = second * 1000
      const device = await message('deviceState')
      const car = await message('carState')
      const peripheral = await message('peripheralState')
      const gps = await message('gpsLocation')
      expect(device.uptime).toBe(193260 + second)
      expect(device.powerDrawW).toBeGreaterThan(0)
      expect((peripheral.voltage * peripheral.current) / 1e6).toBeCloseTo(device.powerDrawW)
      expect(gps.hasFix).toBe(true)
      expect(gps.unixTimestampMillis).toBe(Date.now())
      expect(car.vEgo).toBeGreaterThanOrEqual(0)
      expect(car.vEgo).toBeLessThan(28)
      const previous = samples.at(-1)
      // The recorded drive repeats every 60 s: it starts again from a standstill.
      if (previous && second % 60) expect(Math.abs(car.vEgo - previous.speed)).toBeLessThan(2.5)
      samples.push({
        speed: car.vEgo,
        power: device.powerDrawW.toFixed(1),
        voltage: (peripheral.voltage / 1000).toFixed(1),
        temperature: Math.round(device.cpuTempC[1]),
        ram: Math.round(device.memoryUsagePercent),
        accuracy: Math.round(gps.horizontalAccuracy * 100),
      })
    }
    for (const key of ['speed', 'power', 'voltage', 'temperature', 'ram', 'accuracy'] as const) expect(new Set(samples.map((sample) => sample[key])).size).toBeGreaterThan(2)
    client.close()
    expect(await message('deviceState')).toMatchObject({ started: true, uptime: 193380 })
    const reopened = createDemoClient(await AppClient.fromRandomKeys())
    try {
      expect(await reopened.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'getMessage', { service: 'deviceState' })).toMatchObject({ deviceState: { started: true } })
    } finally {
      reopened.close()
    }
  } finally {
    client.close()
    clock.mockRestore()
    wallClock.mockRestore()
  }
})

test('demo session configuration starts telemetry without changing real pairings', async () => {
  const previousWindow = globalThis.window
  Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
  const base = await AppClient.fromRandomKeys()
  const configure = spyOn(base, 'configure').mockImplementation(() => {})
  const client = createDemoClient(base)
  let updates = 0
  client.onevent = (name) => {
    if (name === 'liveState') updates++
  }
  const options = { peer: DEMO_DEVICE_PUBLIC_KEY, bluetoothDevices: {}, active: true, pairing: false, relay: 'wss://api.asius.ai' }
  try {
    client.configure(options)
    expect(updates).toBe(1)
    expect(configure).not.toHaveBeenCalled()
    expect(client.transportConnected('web', DEMO_DEVICE_PUBLIC_KEY)).toBe(true)
    expect(base.peers[DEMO_DEVICE_PUBLIC_KEY]).toBeUndefined()
    expect(client.peers[DEMO_DEVICE_PUBLIC_KEY]).toBeDefined()
    client.configure({ ...options, peer: 'another-device' })
    expect(configure).toHaveBeenCalledTimes(1)
    expect(client.removePeer(DEMO_DEVICE_PUBLIC_KEY)).toBe(true)
    expect(client.peers[DEMO_DEVICE_PUBLIC_KEY]).toBeUndefined()
  } finally {
    client.close()
    configure.mockRestore()
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow })
  }
})
