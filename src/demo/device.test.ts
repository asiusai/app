import { expect, test } from 'bun:test'
import { DemoDevice } from './device.ts'
import { DemoCloud } from './cloud.ts'
import { demoRecording } from './recording.ts'
import { DemoCan } from './can.ts'
import { LiveCanData } from '../live-can-data.ts'
import { createDemoClient } from './client.ts'
import { WebAppClient } from '../core/web-client.ts'
import { READ_PERMISSIONS } from '../device-methods.ts'
import { DEMO_DEVICE_PUBLIC_KEY, demoInvitation } from './identity.ts'
import { readDevicePreview, readDeviceRoute } from '../navigation-route.ts'
import type { AppClient } from '../app-client.ts'
import { DEMO_SOFTWARE_URL } from './device.ts'
import { DEVICE_BUSY, DeviceRpcError, METHOD_NOT_AVAILABLE } from '../device-errors.ts'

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
  const cloud = new DemoCloud(async () => new Response(null, { status: 404 }))
  const device = new DemoDevice({
    publicKey: 'app',
    label: 'Test app',
    cloud,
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
  const save = (params: Record<string, unknown>) => call('setParams', { params })
  const saveSettings = (settings: Record<string, unknown>) => call('setSettings', { settings })
  return {
    saveSettings,
    cloud,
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
  expect(await call('setNavigationDestination', { destination: { ...destination, previewRevision: preview.revision, routeIndex: 1 } })).toBeNull()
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
  await call('setNavigationDestination', { destination: null })
  expect(device.snapshot().navigation.status).toBe('idle')
  await expect(call('getNavigationRoute', { revision: state.navigation.revision })).rejects.toThrow('unavailable')
})

test('demo parameters load all readable params via getParams and enforce busy and protected rules', async () => {
  const { call, save, saveSettings, device } = setup()
  const all = (await call('getParams')) as Record<string, unknown>
  // Blocked and VamOS settings are omitted from getParams().
  expect(all.DongleId).toBeUndefined()
  expect(all.SshEnabled).toBeUndefined()
  expect(all.IsMetric).toBe(true)
  expect(device.snapshot().car).toEqual({ brand: 'tesla', fingerprint: 'TESLA_MODEL_3' })
  await expect(save({ SshEnabled: true })).rejects.toThrow('managed')
  const busy = (await saveSettings({ SshEnabled: true }).catch((error: unknown) => error)) as DeviceRpcError
  expect([busy.code, busy.data]).toEqual([DEVICE_BUSY, { reason: 'engaged' }])
  await expect(save({ JoystickDebugMode: true })).rejects.toThrow('DemoDriving')
  await save({ DemoDriving: false })
  expect(device.snapshot().busy).toBeNull()
  expect(await saveSettings({ SshEnabled: true })).toEqual({ SshEnabled: true })
  expect(device.snapshot().settings).toMatchObject({ SshEnabled: true })
  expect(await call('getSettings', { names: ['SshEnabled'] })).toEqual({ SshEnabled: true })
  await save({ JoystickDebugMode: true })
  expect(await call('getParams', { names: ['JoystickDebugMode'] })).toEqual({ JoystickDebugMode: true })
  await save({ JoystickDebugMode: false })
  // All keys or none.
  await expect(call('setParams', { params: { IsMetric: false, LongitudinalPersonality: 3 } })).rejects.toThrow('personality')
  await expect(call('setParams', { params: { HasAcceptedTerms: 'bad' } })).rejects.toThrow('protected')
})

test('demo Wi-Fi, updates, reboot, calibration and setup have confirmed state transitions', async () => {
  const { call, save, device, advance } = setup()
  await expect(call('connectNetwork', { ssid: 'Garage', password: 'short' })).rejects.toThrow('password')
  expect(await call('connectNetwork', { ssid: 'Garage', password: 'demo-password' })).toBeNull()
  await call('setNetworkMetered', { metered: 'metered' })
  await expect(call('setNetworkMetered', { metered: 1 })).rejects.toThrow()
  expect(await call('getNetworkState', { scan: true })).toMatchObject({ networkType: 'wifi', wifi: { ssid: 'Garage', status: 'connected' }, metered: 'metered' })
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
  expect(device.snapshot().version).toMatchObject({ version: '1.0.1', commit: '89c77b0' })
  await call('setOnboarding', { onboarding: null })
  expect(device.snapshot().onboarding.complete).toBe(false)
  await call('setOnboarding', { onboarding: { termsVersion: 'demo' } })
  await call('setOnboarding', { onboarding: { trainingVersion: 'demo', recordFront: true } })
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
  await expect(call('getCapabilities')).rejects.toThrow('offline')
  device.addPeer('app')
  // getParams belongs to the program.
  expect(await call('getCapabilities')).toMatchObject({ os: { version: '18.17' }, stack: null })
  expect(((await call('getCapabilities')) as { os: { methods: string[] } }).os.methods).toContain('getSettings')
  await expect(call('getParams', { names: ['IsMetric'] })).rejects.toThrow('Method not available')
  expect(await call('getSettings', { names: ['SshEnabled'] })).toEqual({ SshEnabled: false })
  await expect(call('getNavigationRoute', { revision: 'a'.repeat(64) })).rejects.toThrow('Method not available')
})

test('demo terminal reaches subscribers, edits device state, and stays isolated from real peers', async () => {
  const base = await WebAppClient.fromRandomKeys()
  const demo = createDemoClient(base)
  const output: any[] = []
  const unsubscribe = demo.subscribeEvents((name, payload, from) => {
    if (name === 'terminal' && from === DEMO_DEVICE_PUBLIC_KEY) output.push(payload)
  })
  try {
    await demo.callMethod(DEMO_DEVICE_PUBLIC_KEY, 'setParams', { params: { DemoDriving: false } })
    await demo.sendEvent(DEMO_DEVICE_PUBLIC_KEY, 'terminal', { action: 'open', sessionId: 'test' })
    const input = 'params put IsMetric false\rparams get IsMetric\r'
    await demo.sendEvent(DEMO_DEVICE_PUBLIC_KEY, 'terminal', { action: 'data', sessionId: 'test', data: btoa(input) })
    expect(output[0].action).toBe('opened')
    expect(output).toContainEqual({ action: 'ack', sessionId: 'test', bytes: input.length })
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
  const { device, cloud, call, save, advance } = setup()
  await expect(call('getPairingUrl', { permissions: READ_PERMISSIONS })).rejects.toThrow('Device is busy: engaged')
  await save({ DemoDriving: false })
  const challenge = (await call('getTimeChallenge')) as { challenge: string }
  expect(await call('syncTime', { ...challenge, unixTimeMs: Date.now() })).toMatchObject({ accepted: true })
  await expect(call('syncTime', { ...challenge, unixTimeMs: Date.now() })).rejects.toThrow('already used')
  const invitation = (await call('getPairingUrl', { permissions: READ_PERMISSIONS })) as string
  expect(demoInvitation(new URLSearchParams(new URL(invitation).hash.slice(1)).get('token')!)?.publicKey).toBe(DEMO_DEVICE_PUBLIC_KEY)
  expect(demoInvitation('real-device-token')).toBeUndefined()
  // The app names device files. Progress and storage use storage paths.
  const paths = ['00000001--0d3e0d3e0d--0/fcamera.mp4']
  const stored = 'recordings/00000001--0d3e0d3e0d/files/0/fcamera.mp4'
  const storedLength = demoRecording.files.find((file) => file.path === stored)!.storedLength
  expect(await call('requestRouteUpload', { paths })).toEqual({ queued: paths, uploaded: [] })
  advance(3000)
  expect(await call('getRouteUploadProgress', {})).toMatchObject({ path: stored, sent: storedLength, total: storedLength })
  expect(cloud.uploaded.has(stored)).toBe(true)
  expect(await call('requestRouteUpload', { paths })).toEqual({ queued: [], uploaded: paths })
  await expect(call('requestRouteUpload', { paths: ['recordings/00000001--0d3e0d3e0d/files/0/fcamera.mp4'] })).rejects.toThrow('invalid recording path')
  await expect(call('requestRouteUpload', { paths: ['00000002--0d3e0d3e0d--0/fcamera.mp4'] })).rejects.toThrow('unavailable')
  await call('removeAuthorizedPeer', { publicKey: 'app' })
  expect(device.connected).toBe(false)
  await expect(call('getParams', { names: [] })).rejects.toThrow('offline')
})

test('demo authorized peers enforce optional expiry and keep one permanent write peer', async () => {
  const { call, save, advance } = setup()
  await save({ DemoDriving: false })
  const baseSec = Math.floor(Date.now() / 1000)
  // Cannot put expiry on the only permanent write peer
  const listed = (await call('getAuthorizedPeers')) as { peers: { publicKey: string; expiresAt?: number | null }[] }
  const selfKey = listed.peers[0].publicKey
  await expect(call('setAuthorizedPeer', { publicKey: selfKey, permissions: { storage: true, read: true, write: true }, expiresAt: baseSec + 3600 })).rejects.toThrow('permanent full access')
  // Add an expiring peer, verify it appears, then expires when clock advances
  const added = (await call('setAuthorizedPeer', {
    publicKey: 'AgentKey111111111111111111111111111111111111',
    storagePublicKey: 'S'.repeat(1622),
    label: 'Gemini',
    permissions: READ_PERMISSIONS,
    expiresAt: baseSec + 60,
  })) as { expiresAt?: number | null }
  expect(added.expiresAt).toBe(baseSec + 60)
  const before = (await call('getAuthorizedPeers')) as { peers: { publicKey: string }[] }
  expect(before.peers.some((p) => p.publicKey === 'AgentKey111111111111111111111111111111111111')).toBe(true)
  advance(120_000)
  const after = (await call('getAuthorizedPeers')) as { peers: { publicKey: string }[] }
  expect(after.peers.some((p) => p.publicKey === 'AgentKey111111111111111111111111111111111111')).toBe(false)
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
  const capabilities = (await call('getCapabilities')) as { stack: { url: string; name: string; methods: string[] } }
  expect(capabilities.stack.url).toBe(DEMO_SOFTWARE_URL)
  expect(capabilities.stack.methods).toContain('startStream')
  expect(capabilities.stack.methods).not.toContain('getCapabilities')
  expect(device.snapshot()).toMatchObject({ stack: { url: DEMO_SOFTWARE_URL, name: 'openpilot' }, busy: 'engaged', os: { version: '18.17' } })
  const busy = (await call('uninstallStack').catch((error: unknown) => error)) as DeviceRpcError
  expect(busy).toBeInstanceOf(DeviceRpcError)
  expect(busy.code).toBe(DEVICE_BUSY)
  await save({ DemoDriving: false })
  expect(await call('uninstallStack')).toEqual({ removed: '/data/openpilot' })
  const empty = device.snapshot()
  expect(empty).toMatchObject({ stack: null, busy: null })
  expect(empty.services).toBeUndefined()
  expect(empty.softwareUpdate).toBeUndefined()
  const missing = (await call('startStream', { sdp: '', cameras: [], bridgeServicesOut: [] }).catch((error: unknown) => error)) as DeviceRpcError
  expect(missing.code).toBe(METHOD_NOT_AVAILABLE)
  expect(await call('getStackBranches', { url: 'asiusai/openpilot' })).toEqual({ url: DEMO_SOFTWARE_URL, default: 'master', branches: ['master', 'release'] })
  expect(await call('getStackBranches', { url: `${DEMO_SOFTWARE_URL}.git` })).toMatchObject({ default: 'master' })
  await expect(call('getStackBranches', { url: 'owner/unknown' })).rejects.toThrow('Cannot read the repository')
  await expect(call('getStackBranches', { url: 'file:///data/repo' })).rejects.toThrow('owner/repository')
  await expect(call('installStack', { url: 'https://example.com/owner/no-launch.git' })).rejects.toThrow('launch.sh')
  expect(device.snapshot().stack).toBeNull()
  expect(await call('installStack', { url: 'https://example.com/owner/other.git', branch: 'main' })).toMatchObject({ url: 'https://example.com/owner/other.git', branch: 'main' })
  expect(((await call('getCapabilities')) as { stack: { url: string } }).stack.url).toBe('https://example.com/owner/other.git')
  expect(device.snapshot().version).toMatchObject({ branch: 'main' })
})

test('demo runs openpilot and serves its onboarding pages with a driver view face check', async () => {
  const { device, call, save, advance } = setup()
  expect(device.snapshot().stack).toMatchObject({ url: 'https://github.com/asiusai/openpilot', branch: 'master', path: '/data/openpilot' })
  expect(((await call('getCapabilities')) as { stack: { name: string; methods: string[] } }).stack.methods).toContain('getOnboarding')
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
  await expect(call('setStorageHost', { storage: 'https://storage.asius.ai', terms: '2026-12-15' })).rejects.toThrow('does not register')
})
