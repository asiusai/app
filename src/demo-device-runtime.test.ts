import { expect, test } from 'bun:test'
import { DemoDevice } from './demo-device-runtime.ts'
import { DemoCan } from './demo-can.ts'
import { LiveCanData } from './live-can-data.ts'
import { createDemoClient } from './demo-client.ts'
import { WebAppClient } from './core/web-client.ts'
import { DEMO_DEVICE_PUBLIC_KEY, demoInvitation } from './demo-device.ts'
import { readDevicePreview, readDeviceRoute } from './navigation-route.ts'
import { loadParameterCatalog, loadParameterValue, saveParameterValue } from './parameter-values.ts'
import type { AppClient } from './app-client.ts'
import type { DeviceParameter } from './device-methods.ts'
import { DEMO_SOFTWARE_URL } from './demo-device-runtime.ts'
import { DEVICE_BUSY, DeviceRpcError, METHOD_NOT_AVAILABLE } from './device-errors.ts'

const destination = { latitude: 59.437, longitude: 24.7736, name: 'Main Street', address: 'Tallinn' }
const route = {
  distance: 1100,
  duration: 120,
  geometry: {
    coordinates: [
      [24.7536, 59.437],
      [24.7636, 59.437],
      [24.7736, 59.437],
    ],
  },
  legs: [
    {
      steps: [
        { distance: 500, duration: 60, maneuver: { type: 'depart', instruction: 'Head east' }, bannerInstructions: [{ distanceAlongGeometry: 500, primary: { text: 'Main Street', type: 'turn', modifier: 'right' } }] },
        { distance: 600, duration: 60, maneuver: { type: 'turn', modifier: 'right', instruction: 'Turn right onto Main Street' } },
        { distance: 0, duration: 0, maneuver: { type: 'arrive', instruction: 'You have arrived' } },
      ],
    },
  ],
}
function setup() {
  let now = 0
  const events: { name: string; payload: unknown }[] = []
  const requests: { path: string; params: Record<string, string> }[] = []
  const device = new DemoDevice({
    publicKey: 'app',
    label: 'Test app',
    emit: (name, payload) => events.push({ name, payload }),
    changed: () => {},
    clock: () => now,
    installDelay: 0,
    branchDelay: 0,
    stream: async () => ({ sdp: 'answer', type: 'answer' }),
    fetchMap: async (path, params) => {
      requests.push({ path, params })
      if (path.endsWith('/suggest')) return Response.json({ suggestions: [{ mapbox_id: 'place.test', name: 'Main Street' }] })
      if (path.includes('/retrieve/')) return Response.json({ features: [{ geometry: { coordinates: [24.7736, 59.437] } }] })
      return Response.json({ routes: [route, { ...route, duration: 180 }] })
    },
  })
  const call = (method: string, params?: unknown) => device.call(method, params)
  const app = { callMethod: (_peer: string, method: string, params?: unknown) => call(method, params) } as AppClient
  const save = (params: Record<string, unknown>) => call('saveParams', { params })
  const saveSettings = (settings: Record<string, unknown>) => call('setSettings', { settings })
  return {
    saveSettings,
    device,
    call,
    save,
    app,
    requests,
    events,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('demo navigation uses normal device previews, selected routes, transfers, and cancellation', async () => {
  const { app, call, device, requests, advance, save } = setup()
  expect(await call('searchNavigation', { query: 'Main Street', session: 'session' })).toMatchObject({ suggestions: [{ mapbox_id: 'place.test' }] })
  expect(await call('retrieveNavigationLocation', { mapboxId: 'place.test', session: 'session' })).toEqual({ latitude: destination.latitude, longitude: destination.longitude })
  const preview = await readDevicePreview(app, DEMO_DEVICE_PUBLIC_KEY, destination, new AbortController().signal)
  expect(preview.routes).toHaveLength(2)
  expect(await call('setNavDestination', { ...destination, previewRevision: preview.revision, routeIndex: 1 })).toBeNull()
  const state = device.snapshot()
  const active = await readDeviceRoute(app, DEMO_DEVICE_PUBLIC_KEY, state.navigation.revision!, new AbortController().signal)
  expect(active.duration).toBe(180)
  expect(requests.filter(({ path }) => path.startsWith('directions'))).toHaveLength(1)
  advance(1000)
  expect(device.snapshot().services.gpsLocation.longitude).toBeGreaterThan(24.7536)
  await save({ DemoDriving: false })
  const position = device.snapshot().services.gpsLocation.longitude
  advance(5000)
  expect(device.snapshot().services.gpsLocation.longitude).toBe(position)
  await save({ DemoDriving: true })
  advance(120000)
  expect(device.snapshot().services.navInstruction?.maneuverType).toBe('arrive')
  await call('clearNavDestination')
  expect(device.snapshot().navigation.status).toBe('idle')
  await expect(call('getNavigationRoute', { revision: state.navigation.revision })).rejects.toThrow('unavailable')
})

test('demo parameters use the normal paged, chunked editor and reject stale writes', async () => {
  const { app, call, save, saveSettings, device } = setup()
  const signal = new AbortController().signal
  let catalog: DeviceParameter[] = []
  await loadParameterCatalog(app, DEMO_DEVICE_PUBLIC_KEY, signal, (value) => {
    catalog = value
  })
  const find = (name: string) => catalog.find((entry) => entry.name === name)!
  expect(find('DongleId').readOnlyReason).toBeTruthy()
  // VamOS settings are not program params.
  expect(find('SshEnabled')).toBeUndefined()
  await expect(save({ SshEnabled: true })).rejects.toThrow('managed')
  const busy = (await saveSettings({ SshEnabled: true }).catch((error: unknown) => error)) as DeviceRpcError
  expect([busy.code, busy.data]).toEqual([DEVICE_BUSY, { reason: 'engaged' }])
  await expect(saveParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('JoystickDebugMode'), 'true', signal)).rejects.toThrow('DemoDriving')
  await saveParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('DemoDriving'), 'false', signal)
  expect(device.snapshot().busy).toBeNull()
  expect(await saveSettings({ SshEnabled: true })).toEqual({ SshEnabled: true })
  expect(device.snapshot().settings).toMatchObject({ SshEnabled: true })
  expect(await call('getSettings', { names: ['SshEnabled'] })).toEqual({ SshEnabled: true })
  await saveParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('JoystickDebugMode'), 'true', signal)
  await save({ JoystickDebugMode: false })
  await expect(saveParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('JoystickDebugMode'), 'true', signal)).rejects.toThrow('changed')
  const large = await loadParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('DemoLargeText'), signal)
  expect(large.length).toBeGreaterThan(8192)
  const changed = await saveParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, find('DemoLargeText'), large + 'Saved', signal)
  expect(await loadParameterValue(app, DEMO_DEVICE_PUBLIC_KEY, changed, signal)).toBe(large + 'Saved')
  // All keys or none.
  await expect(call('saveParams', { params: { IsMetric: false, LongitudinalPersonality: 3 } })).rejects.toThrow('personality')
  await expect(call('saveParams', { params: { HasAcceptedTerms: 'bad' } })).rejects.toThrow('protected')
})

test('demo Wi-Fi, updates, reboot, calibration and setup have confirmed state transitions', async () => {
  const { call, save, device, advance } = setup()
  await expect(call('connectNetwork', { ssid: 'Garage', password: 'short' })).rejects.toThrow('password')
  expect(await call('connectNetwork', { ssid: 'Garage', password: 'demo-password' })).toBeNull()
  await call('setNetworkMetered', { metered: 'metered' })
  await expect(call('setNetworkMetered', { metered: 1 })).rejects.toThrow()
  expect(await call('refreshNetworks')).toMatchObject({ networkType: 'wifi', wifi: { ssid: 'Garage', status: 'connected' }, metered: 'metered' })
  await call('disconnectNetwork')
  expect(await call('getNetworkState')).toMatchObject({ networkType: 'none', wifi: { ssid: null, status: 'disconnected' } })
  await call('connectNetwork', { ssid: 'Garage' })
  await expect(call('checkSoftwareUpdate')).rejects.toThrow('DemoDriving')
  await save({ DemoDriving: false })
  await call('checkSoftwareUpdate')
  advance(1100)
  expect(await call('getParams', { names: ['UpdaterFetchAvailable', 'UpdaterState'] })).toMatchObject({ UpdaterFetchAvailable: true, UpdaterState: 'idle' })
  await call('downloadSoftwareUpdate')
  advance(2500)
  expect(await call('getParams', { names: ['UpdaterProgress'] })).toMatchObject({ UpdaterProgress: 50 })
  advance(2500)
  await call('installSoftwareUpdate')
  expect(device.connected).toBe(false)
  advance(1500)
  expect(await call('getVersion')).toMatchObject({ version: '1.0.1-demo' })
  await call('resetOnboarding')
  expect(device.snapshot().onboarding.complete).toBe(false)
  await call('acceptTerms', { version: 'demo' })
  await call('completeTraining', { version: 'demo', recordFront: true })
  expect(device.snapshot().onboarding.complete).toBe(true)
  await save({ DemoDriving: true, CalibrationParams: null })
  expect(device.snapshot().services.extrinsicsCalibration?.calPerc).toBe(0)
  advance(30000)
  expect(device.snapshot().services.extrinsicsCalibration?.calStatus).toBe('calibrated')
  await save({ DoShutdown: true })
  expect(device.connected).toBe(false)
  device.resume()
  advance(1500)
  expect(device.connected).toBe(true)
})

test('factory reset waits for the busy lock and removes software and every paired app', async () => {
  const { call, save, saveSettings, device, advance } = setup()
  device.addPeer('other')
  await expect(call('factoryReset')).rejects.toThrow('Device is busy: engaged')
  await save({ DemoDriving: false, IsMetric: false })
  await saveSettings({ SshEnabled: true })
  await call('setUpdateBranch', { branch: 'staging' })
  expect(await call('factoryReset')).toBeNull()
  advance(2000)
  expect(device.peers.size).toBe(0)
  await expect(call('getVersion')).rejects.toThrow('offline')
  device.addPeer('app')
  // getVersion and getParams belong to the program.
  await expect(call('getVersion')).rejects.toThrow('Method not available')
  expect(await call('getCapabilities')).toMatchObject({ os: { version: '18.17' }, program: null, software: null })
  expect(((await call('getCapabilities')) as { os: { methods: string[] } }).os.methods).toContain('getSettings')
  await expect(call('getParams', { names: ['IsMetric'] })).rejects.toThrow('Method not available')
  expect(await call('getSettings', { names: ['SshEnabled'] })).toEqual({ SshEnabled: false })
  await expect(call('getNavigationState')).rejects.toThrow('Method not available')
})

test('demo terminal reaches subscribers, edits device state, and stays isolated from real peers', async () => {
  const base = await WebAppClient.fromRandomKeys()
  const demo = createDemoClient(base)
  const output: any[] = []
  const unsubscribe = demo.subscribeEvents((name, payload, from) => {
    if (name === 'terminal' && from === DEMO_DEVICE_PUBLIC_KEY) output.push(payload)
  })
  try {
    await demo.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'saveParams', { params: { DemoDriving: false } })
    await demo.sendEvent(DEMO_DEVICE_PUBLIC_KEY, 'terminal', { action: 'open', sessionId: 'test' })
    await demo.sendEvent(DEMO_DEVICE_PUBLIC_KEY, 'terminal', { action: 'input', sessionId: 'test', data: btoa('params put IsMetric false\rparams get IsMetric\r') })
    expect(output[0].action).toBe('opened')
    expect(
      output
        .filter((message) => message.action === 'data')
        .map((message) => atob(message.data))
        .join(''),
    ).toContain('\r\nfalse\r\n')
    expect(await demo.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'getParams', { names: ['IsMetric'] })).toEqual({ IsMetric: false })
    expect(base.peers[DEMO_DEVICE_PUBLIC_KEY]).toBeUndefined()
    expect(demo.transportConnected('bluetooth', DEMO_DEVICE_PUBLIC_KEY)).toBe(false)
    await expect(demo.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'notImplemented')).rejects.toThrow('Unknown')
  } finally {
    unsubscribe()
    demo.close()
  }
})

test('demo CAN replay preserves frames, applies acknowledgement backpressure and loops monotonically', () => {
  const source = new DemoCan({
    count: 2,
    fingerprint: 'TESLA_MODEL_3',
    messages: [
      {
        key: '0:100',
        address: 100,
        bus: 0,
        samples: [
          { time: 0, hex: '01AB', valid: true },
          { time: 0.01, hex: '02CD', valid: true },
        ],
      },
    ],
  })
  const receiver = new LiveCanData()
  for (let sequence = 1; sequence <= 8; sequence++) {
    const packet = source.next(10)!
    expect(packet.sequence).toBe(sequence)
    receiver.receive(packet)
  }
  expect(source.next(10)).toBeUndefined()
  source.ack(8)
  const packet = source.next(10)!
  receiver.receive(packet)
  expect(packet.sequence).toBe(9)
  expect(receiver.snapshot().count).toBe(9)
  expect(receiver.snapshot().messages[0].samples[1].hex).toBe('02CD')
  expect(() => source.ack(100)).toThrow('acknowledgement')
})

test('time challenges, invitations, revocation and uploads enforce their lifecycle', async () => {
  const { device, call, save, advance } = setup()
  await expect(call('getPairingUrl', { role: 'read' })).rejects.toThrow('Device is busy: engaged')
  await save({ DemoDriving: false })
  const challenge = (await call('getTimeChallenge')) as { challenge: string }
  expect(await call('syncTime', { ...challenge, unixTimeMs: Date.now() })).toMatchObject({ accepted: true })
  await expect(call('syncTime', { ...challenge, unixTimeMs: Date.now() })).rejects.toThrow('already used')
  const invitation = (await call('getPairingUrl', { role: 'read' })) as string
  expect(demoInvitation(new URLSearchParams(new URL(invitation).hash.slice(1)).get('token')!)?.publicKey).toBe(DEMO_DEVICE_PUBLIC_KEY)
  expect(demoInvitation('real-device-token')).toBeUndefined()
  const paths = ['recordings/demo-drive/files/0/fcamera.mp4']
  expect(await call('requestRouteUpload', { paths })).toEqual({ queued: paths, uploaded: [] })
  advance(3000)
  expect(await call('getRouteUploadProgress', {})).toMatchObject({ sent: 1000000, total: 1000000 })
  expect(await call('requestRouteUpload', { paths })).toEqual({ queued: [], uploaded: paths })
  await expect(call('requestRouteUpload', { paths: ['recordings/real-device/files/0/fcamera.mp4'] })).rejects.toThrow('unavailable')
  await call('removeAuthorizedPeer', { publicKey: 'app' })
  expect(device.connected).toBe(false)
  await expect(call('getParams', { names: [] })).rejects.toThrow('offline')
})

test('native transport shutdown cannot disconnect the active local demo', async () => {
  const base = await WebAppClient.fromRandomKeys()
  Object.defineProperty(base, 'native', { value: true })
  base.configure = () => base.ontransportchange?.({ kind: 'web', connected: false, connecting: false })
  const demo = createDemoClient(base)
  let connected = false
  demo.ontransportchange = (state) => {
    connected = state.connected
  }
  try {
    demo.configure({ peer: DEMO_DEVICE_PUBLIC_KEY, bluetoothDevices: {}, active: true, pairing: false, relay: 'wss://api.asius.ai' })
    expect(connected).toBe(true)
    base.ontransportchange?.({ kind: 'web', connected: false, connecting: false })
    expect(connected).toBe(true)
    demo.configure({ peer: DEMO_DEVICE_PUBLIC_KEY, bluetoothDevices: {}, active: false, pairing: false, relay: 'wss://api.asius.ai' })
    expect(demo.transportConnected('web', DEMO_DEVICE_PUBLIC_KEY)).toBe(false)
  } finally {
    demo.close()
  }
})

test('demo starts with its program, uninstalls it, and installs a chosen repository', async () => {
  const { device, call, save } = setup()
  const capabilities = (await call('getCapabilities')) as { program: { methods: string[] }; software: { url: string } }
  expect(capabilities.software.url).toBe(DEMO_SOFTWARE_URL)
  expect(capabilities.program.methods).toContain('startStream')
  expect(capabilities.program.methods).not.toContain('getCapabilities')
  expect(device.snapshot()).toMatchObject({ software: { url: DEMO_SOFTWARE_URL }, program: { name: 'openpilot' }, busy: 'engaged', os: { version: '18.17' } })
  const busy = (await call('uninstallSoftware').catch((error: unknown) => error)) as DeviceRpcError
  expect(busy).toBeInstanceOf(DeviceRpcError)
  expect(busy.code).toBe(DEVICE_BUSY)
  await save({ DemoDriving: false })
  expect(await call('uninstallSoftware')).toEqual({ removed: '/data/openpilot' })
  const empty = device.snapshot()
  expect(empty).toMatchObject({ software: null, program: null, busy: null })
  expect(empty.services).toBeUndefined()
  expect(empty.softwareUpdate).toBeUndefined()
  const missing = (await call('startStream', { sdp: '', cameras: [], bridgeServicesOut: [] }).catch((error: unknown) => error)) as DeviceRpcError
  expect(missing.code).toBe(METHOD_NOT_AVAILABLE)
  expect(await call('getSoftware')).toEqual({ installed: null, install: { state: 'idle' } })
  expect(await call('getSoftwareBranches', { url: 'asiusai/openpilot' })).toEqual({ url: DEMO_SOFTWARE_URL, default: 'master', branches: ['master', 'release'] })
  expect(await call('getSoftwareBranches', { url: `${DEMO_SOFTWARE_URL}.git` })).toMatchObject({ default: 'master' })
  await expect(call('getSoftwareBranches', { url: 'owner/unknown' })).rejects.toThrow('Cannot read the repository')
  await expect(call('getSoftwareBranches', { url: 'file:///data/repo' })).rejects.toThrow('owner/repository')
  await expect(call('installSoftware', { url: 'https://example.com/owner/no-launch.git' })).rejects.toThrow('launch.sh')
  expect(device.snapshot().software).toBeNull()
  expect(await call('installSoftware', { url: 'https://example.com/owner/other.git', branch: 'main' })).toMatchObject({ url: 'https://example.com/owner/other.git', branch: 'main' })
  expect(((await call('getCapabilities')) as { software: { url: string } }).software.url).toBe('https://example.com/owner/other.git')
  expect(device.snapshot().version).toMatchObject({ branch: 'main' })
  expect(await call('checkOsUpdate')).toEqual({ current: '18.17', available: null, state: null })
  await expect(call('installOsUpdate')).rejects.toThrow('No VamOS update')
})

test('demo runs openpilot and serves its onboarding pages with a driver view face check', async () => {
  const { device, call, save, advance } = setup()
  expect(device.snapshot().software).toMatchObject({ url: 'https://github.com/asiusai/openpilot', branch: 'master', path: '/data/openpilot' })
  expect(((await call('getCapabilities')) as { program: { name: string; methods: string[] } }).program.methods).toContain('getOnboarding')
  const onboarding = (await call('getOnboarding')) as { terms: { title: string; url: string }; training: { pages: { kind: string; title: string }[] } }
  expect(onboarding.terms).toMatchObject({ title: 'openpilot terms', url: 'https://asius.ai/terms-of-service' })
  expect(onboarding.training.pages.map((page) => page.kind)).toEqual(['info', 'info', 'info', 'info', 'info', 'cabin-check', 'record-front'])
  expect(onboarding.training.pages[0].title).toBe('Welcome to openpilot')
  await save({ DemoDriving: false })
  expect(device.snapshot().services.driverMonitoringState).toBeUndefined()
  await save({ IsDriverViewEnabled: true })
  expect(device.snapshot().services.driverMonitoringState.visionPolicyState.faceDetected).toBe(false)
  advance(1500)
  expect(device.snapshot().services.driverMonitoringState.visionPolicyState.faceDetected).toBe(true)
  await save({ IsDriverViewEnabled: false })
  expect(device.snapshot().services.driverMonitoringState).toBeUndefined()
  await expect(call('getServiceRegistration', { terms: '2026-12-15' })).rejects.toThrow('does not register')
})
