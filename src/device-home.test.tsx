import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeviceHome, DeviceHomeAlerts, DeviceStatusSummary, type DeviceHomeInfo } from './device-home.tsx'

const render = (info: DeviceHomeInfo) =>
  renderToStaticMarkup(
    <>
      <DeviceStatusSummary info={info} />
      <DeviceHomeAlerts info={info} onControls={() => {}} />
      <DeviceHome info={info} onControls={() => {}} onRoutes={() => {}} onLive={() => {}} />
    </>,
  )
const current = (): DeviceHomeInfo => ({
  connected: true,
  software: {},
  liveState: {
    receivedAt: Date.now(),
    services: { deviceState: { started: true }, selfdriveState: { alertStatus: 'userPrompt', alertText1: 'Pay attention' }, managerState: { processes: [] } },
  },
})

test('home hides cached driving alerts and ignition when device state is stale or disconnected', () => {
  const info = current()
  expect(render(info)).toContain('Pay attention')
  info.liveState!.receivedAt! -= 10000
  expect(render(info)).not.toContain('Pay attention')
  expect(render(info)).not.toContain('Ignition on')
  const offline = render({ ...current(), connected: false })
  expect(offline).not.toContain('Pay attention')
  expect(offline).not.toContain('Power:')
  expect(offline).toContain('Voltage: -')
  expect(offline).toContain('aria-label="Settings"')
  expect(offline).toContain('aria-label="Live view"')
  expect(offline).not.toContain('home-software-title')
  expect(offline).not.toContain('Your drives')
})

test('Home stacks notices and places errors before warnings', () => {
  const info = current()
  info.liveState!.services!.managerState = { processes: [{ name: 'modeld', shouldBeRunning: true, running: false }] }
  const html = render(info)
  expect(html).toContain('Openpilot error')
  expect(html).toContain('modeld')
  expect(html).toContain('Pay attention')
  expect(html.indexOf('Openpilot error')).toBeLessThan(html.indexOf('Pay attention'))
  info.liveState!.services!.managerState.processes[0].running = true
  expect(render(info)).toContain('Pay attention')
})

test('lane-change prompts remain visible below warnings and errors', () => {
  const info = current()
  const services = info.liveState!.services!
  services.selfdriveState = { enabled: true, alertType: 'preLaneChangeLeft/warning', alertStatus: 'normal', alertSize: 'mid', alertText1: 'Steer Left', alertText2: 'Confirm Lane Change' }
  let html = render(info)
  expect(html).toContain('Change lane left')
  expect(html).toContain('Steer Left: Confirm Lane Change')
  expect(html).toContain('lucide-arrow-left')
  expect(html).toContain('notice-info')
  services.extrinsicsCalibration = { calStatus: 'uncalibrated', calPerc: 10 }
  html = render(info)
  expect(html).toContain('Calibrating')
  expect(html).toContain('Change lane left')
  expect(html.indexOf('Calibrating')).toBeLessThan(html.indexOf('Change lane left'))
  delete services.extrinsicsCalibration
  services.selfdriveState.alertType = 'laneChangeBlocked/warning'
  services.selfdriveState.alertText1 = 'Car in Blindspot'
  services.selfdriveState.alertText2 = ''
  html = render(info)
  expect(html).toContain('Lane change blocked')
  expect(html).toContain('notice-warning')
  services.managerState = { processes: [{ name: 'modeld', shouldBeRunning: true, running: false }] }
  expect(render(info)).toContain('Openpilot error')
  html = render(info)
  expect(html).toContain('Lane change blocked')
  expect(html.indexOf('Openpilot error')).toBeLessThan(html.indexOf('Lane change blocked'))
})

test('lane-change event prompts clear without fresh engaged device state', () => {
  const info = current()
  const services = info.liveState!.services!
  services.selfdriveState = { enabled: true, alertSize: 'none' }
  services.onroadEvents = [{ name: 'preLaneChangeRight', warning: true }]
  expect(render(info)).toContain('Steer right to confirm when safe')
  services.selfdriveState = { enabled: true, alertStatus: 'userPrompt', alertSize: 'mid', alertText1: 'Take control' }
  expect(render(info)).toContain('Take control')
  expect(render(info)).not.toContain('Change lane right')
  services.selfdriveState = { enabled: false, alertSize: 'none' }
  expect(render(info)).not.toContain('Change lane right')
  services.selfdriveState.enabled = true
  services.deviceState.started = false
  expect(render(info)).not.toContain('Change lane right')
  services.deviceState.started = true
  expect(render({ ...info, connected: false })).not.toContain('Change lane right')
  info.liveState!.receivedAt! -= 6000
  expect(render(info)).not.toContain('Change lane right')
})

test('ignition off hides retained driving and update notices', () => {
  const info = current()
  info.liveState!.services!.deviceState.started = false
  info.liveState!.services!.onroadEvents = [{ name: 'chestnutDisconnected', noEntry: true }]
  info.software.UpdateAvailable = 1
  const html = render(info)
  expect(html).toContain('Ignition off')
  expect(html).not.toContain('Pay attention')
  expect(html).not.toContain('Chestnut disconnected')
  expect(html).not.toContain('Update ready')
  expect(html).not.toContain('Restart to install')
})

test('Home shows incomplete saved calibration with ignition off until fresh live calibration supersedes it', () => {
  const info = current()
  info.liveState!.ignition = false
  info.liveState!.services!.deviceState.started = false
  info.liveState!.savedCalibration = { calStatus: 'uncalibrated', calPerc: 35 }
  expect(render(info)).toContain('Calibration incomplete')
  expect(render(info)).toContain('35% complete')
  info.liveState!.services!.extrinsicsCalibration = { calStatus: 'calibrated' }
  expect(render(info)).not.toContain('Calibration incomplete')
})

test('home shows GPS quality only in the colored indicator and expires stale telemetry', () => {
  const info = current()
  info.liveState!.services!.deviceState = { started: false, cpuTempC: [48], freeSpacePercent: 76 }
  info.liveState!.sampledAt = 20
  info.liveState!.services!.gpsLocation = { connected: true, sampleMonoTime: 20, hasFix: true, latitude: 59.4, longitude: 24.7, horizontalAccuracy: 6 }
  const html = render(info)
  expect(html).toContain('48°C')
  expect(html).not.toContain('±6m')
  expect(html).toContain('GPS: good fix')
  expect(html).toContain('text-emerald-400')
  expect(html).not.toContain('Latitude')
  expect(html).not.toContain('Longitude')
  info.liveState!.receivedAt! -= 10000
  const stale = render(info)
  expect(stale).not.toContain('±6m')
  expect(stale).not.toContain('48°C')
  expect(stale).toContain('GPS disconnected or unavailable')
  expect(stale).not.toContain('GPS settings')
  info.liveState!.receivedAt = Date.now()
  info.liveState!.services!.gpsLocation.hasFix = false
  expect(render(info)).toContain('GPS connected: no satellite fix')
  expect(render(info)).toContain('text-red-400')
  info.liveState!.services!.gpsLocation.hasFix = true
  info.liveState!.services!.gpsLocation.horizontalAccuracy = 20
  expect(render(info)).toContain('GPS: low or unknown accuracy')
  expect(render(info)).toContain('text-amber-400')
  expect(render(info)).not.toContain('GPS settings')
})

test('home indicators distinguish device networking, GPU presence and active recording from connection to the app', () => {
  const info = current()
  info.liveState!.params = { RecordAudio: true }
  info.liveState!.gpu = 'active'
  info.liveState!.services!.deviceState = { started: true, networkType: 'wifi', chestnutPresent: true }
  const html = render(info)
  expect(html).toContain('Wi-Fi')
  expect(html).not.toContain('Experimental')
  expect(html).toContain('External GPU: big model running')
  expect(html).toContain('Recording audio on the device')
  info.liveState!.services!.deviceState = { started: false, networkType: 6, chestnutPresent: false }
  const parked = render(info)
  expect(parked).toContain('Ethernet')
  expect(parked).not.toContain('External GPU: big model running')
  expect(parked).not.toContain('Recording audio on the device')
  info.liveState!.receivedAt! -= 10000
  expect(render(info)).not.toContain('Device network settings')
})

test.each([
  ['active', 'chestnut_green.png', 'big model running'],
  ['loading', 'chestnut.png', 'loading big model'],
  ['ready', 'chestnut.png', 'connected: ready'],
  ['failed', 'chestnut_orange.png', 'error'],
  ['uncompiled', 'chestnut_orange.png', 'model files missing'],
  ['unknown', 'chestnut.png', 'status unavailable'],
])('GPU state %s has a distinct accessible status', (gpu, icon, label) => {
  const info = current()
  info.liveState!.gpu = gpu
  info.liveState!.services!.deviceState.chestnutPresent = true
  const html = render(info)
  expect(html).toContain(`/in-car/${icon}`)
  expect(html).toContain(label)
  expect(html.includes('home-gpu is-loading')).toBe(gpu === 'loading')
})

test('generic USB presence does not imply GPS or GPU operation', () => {
  const info = current()
  const device = info.liveState!.services!.deviceState
  device.usbState = { connected: true }
  device.chestnutPresent = false
  info.liveState!.gpu = 'disconnected'
  expect(render(info)).not.toContain('USB device connected')
  expect(render(info)).toContain('GPS disconnected or unavailable')
  expect(render(info)).not.toContain('home-gpu')
  info.liveState!.gpu = 'failed'
  expect(render(info)).toContain('chestnut_orange.png')
  device.usbState.connected = false
  expect(render(info)).not.toContain('USB device connected')
  device.usbState.connected = true
  info.liveState!.receivedAt! -= 6000
  expect(render(info)).not.toContain('USB device connected')
  expect(render(info)).not.toContain('home-gpu')
})

test('GPU detection without model status never turns the icon green', () => {
  const info = current()
  info.liveState!.services!.deviceState.chestnutPresent = true
  expect(render(info)).toContain('status unavailable')
  expect(render(info)).not.toContain('chestnut_green.png')
})
