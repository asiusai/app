import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeviceHome, DeviceIndicators, IssueBadge, deviceIssues, drivingNotices, lastConnected, type DeviceHomeInfo } from './device-home.tsx'
import { DrivingAlert } from './driving-hud.tsx'
import { deviceFeatures } from './device-capabilities.ts'
import { DEVICE_METHODS, FULL_PERMISSIONS } from './device-methods.ts'

const softwareFeatures = deviceFeatures({ permissions: FULL_PERMISSIONS, os: { version: '18.17', methods: [] }, stack: { url: 'https://example.com/owner/program.git', branch: 'master', name: 'openpilot', version: '0.11.2', methods: Object.keys(DEVICE_METHODS) } })

const personality = { value: 1, disabled: false, onChange: () => {} }
const render = (info: DeviceHomeInfo, selected: number | null = 1) =>
  renderToStaticMarkup(
    <>
      <DeviceIndicators info={info} />
      <IssueBadge info={info} onClick={() => {}} />
      <DrivingAlert notice={drivingNotices(info)[0]} />
      <DeviceHome info={info} onControls={() => {}} onRoutes={() => {}} onShare={() => {}} personality={{ ...personality, value: selected ?? undefined }} />
    </>,
  )
const current = (): DeviceHomeInfo => ({
  connected: true,
  softwareUpdate: {},
  stack: { url: 'https://example.com/owner/program.git', branch: 'master', name: 'openpilot', version: '0.11.2' },
  features: softwareFeatures,
  version: '0.11.2',
  liveState: {
    receivedAt: Date.now(),
    services: { deviceState: { started: true }, selfdriveState: { alertStatus: 'userPrompt', alertText1: 'Pay attention', alertText2: 'Driver distracted' }, managerState: { processes: [] } },
  },
})

test('Home hides cached driving alerts and device controls when state is stale or disconnected', () => {
  const info = current()
  expect(render(info)).toContain('Pay attention')
  info.liveState!.receivedAt! -= 10000
  expect(render(info)).not.toContain('Pay attention')
  expect(render(info)).toMatch(/aria-pressed="true" disabled=""[^>]*>.*?Standard<\/button>/s)
  const offline = render({ ...current(), connected: false })
  expect(offline).not.toContain('Pay attention')
  expect(offline).toContain('Driving personality')
  expect(offline.match(/disabled=""/g)?.length).toBe(3)
  expect(offline).toContain('Drives')
  expect(offline).toContain('Settings')
  expect(offline).not.toContain('Check for updates')
})

test('offline Home shows all three disabled personalities and keeps only the last known selection', () => {
  const info = { ...current(), connected: false }
  const offline = render(info, 0)
  expect(offline).toMatch(/aria-pressed="true" disabled=""[^>]*><svg[^>]*class="[^"]*personality-aggressive/)
  expect(offline.match(/aria-pressed="false" disabled=""/g)).toHaveLength(2)
  expect(render(info, null).match(/aria-pressed="false" disabled=""/g)).toHaveLength(3)
})

test('driving alerts go on the top view and device problems below it', () => {
  const info = current()
  info.liveState!.services!.managerState = { processes: [{ name: 'modeld', shouldBeRunning: true, running: false }] }
  expect(drivingNotices(info).map((notice) => notice.id)).toEqual(['driving-alert'])
  expect(deviceIssues(info).map((notice) => notice.id)).toEqual(['processes'])
  const html = render(info)
  expect(html).toContain('home-driving-alert alert-warning')
  expect(html).toContain('<strong>Pay attention</strong><small>Driver distracted</small>')
  expect(html).toContain('Openpilot error')
  expect(html).toContain('modeld')
  info.liveState!.services!.selfdriveState.alertStatus = 'critical'
  expect(render(info)).toContain('home-driving-alert alert-error')
})

test('device problems list errors before warnings and count in the badge', () => {
  const info = current()
  const services = info.liveState!.services!
  services.selfdriveState = { enabled: true, alertSize: 'none' }
  services.extrinsicsCalibration = { calStatus: 'uncalibrated', calPerc: 10 }
  let html = render(info)
  expect(html).toContain('Calibrating')
  expect(html).toContain('home-issue-badge is-warning')
  expect(html).toContain('aria-label="1 device problem"')
  services.managerState = { processes: [{ name: 'modeld', shouldBeRunning: true, running: false }] }
  html = render(info)
  expect(html.indexOf('Openpilot error')).toBeLessThan(html.indexOf('Calibrating'))
  expect(html).toContain('home-issue-badge is-error')
  expect(html).toContain('aria-label="2 device problems"')
})

test('lane-change prompts show on the top view', () => {
  const info = current()
  const services = info.liveState!.services!
  services.selfdriveState = { enabled: true, alertType: 'preLaneChangeLeft/warning', alertStatus: 'normal', alertSize: 'mid', alertText1: 'Steer Left', alertText2: 'Confirm Lane Change' }
  let html = render(info)
  expect(html).toContain('Change lane left')
  expect(html).toContain('lucide-arrow-left')
  expect(html).toContain('alert-info')
  services.selfdriveState.alertType = 'laneChangeBlocked/warning'
  services.selfdriveState.alertText1 = 'Car in Blindspot'
  services.selfdriveState.alertText2 = ''
  html = render(info)
  expect(html).toContain('Lane change blocked')
  expect(html).toContain('alert-warning')
})

test('lane-change event prompts clear without fresh engaged device state', () => {
  const info = current()
  const services = info.liveState!.services!
  services.selfdriveState = { enabled: true, alertSize: 'none' }
  services.onroadEvents = [{ name: 'preLaneChangeRight', warning: true }]
  expect(render(info)).toContain('Steer right to confirm when safe')
  services.selfdriveState = { enabled: false, alertSize: 'none' }
  expect(render(info)).not.toContain('Change lane right')
  services.selfdriveState.enabled = true
  services.deviceState.started = false
  expect(render(info)).not.toContain('Change lane right')
  services.deviceState.started = true
  expect(render({ ...info, connected: false })).not.toContain('Change lane right')
})

test('a staged update shows on Home and opens Software', () => {
  const info = current()
  info.softwareUpdate.UpdateAvailable = 1
  info.softwareUpdate.UpdaterNewDescription = '0.11.3 (2026-12-01)\nRelease notes'
  const html = render(info)
  expect(html).toContain('openpilot 0.11.3 is ready')
  expect(html).toContain('Install &amp; restart')
  expect(html).not.toContain('Release notes')
  expect(html).toContain('<span class="app-badge is-info">Update ready</span>')
  expect(html).toContain('<dt>openpilot</dt><dd>0.11.2</dd>')
  delete info.softwareUpdate.UpdateAvailable
  expect(render(info)).toContain('<span class="app-badge ">Not checked</span>')
  info.softwareUpdate.UpdaterLastFetchTime = '2026-12-03T10:15:00Z'
  expect(render(info)).toContain('Up to date')
  expect(render(info)).not.toContain('Check for updates')
  expect(render(info)).not.toContain('is ready')
  info.softwareUpdate.UpdaterFetchAvailable = 1
  expect(render(info)).toContain('Download update')
})

test('Home shows incomplete saved calibration while parked until live calibration supersedes it', () => {
  const info = current()
  info.liveState!.services!.deviceState.started = false
  info.liveState!.savedCalibration = { calStatus: 'uncalibrated', calPerc: 35 }
  expect(render(info)).toContain('Calibration incomplete')
  expect(render(info)).toContain('35% complete')
  info.liveState!.services!.extrinsicsCalibration = { calStatus: 'calibrated' }
  expect(render(info)).not.toContain('Calibration incomplete')
})

test('header indicators show recording only from fresh state', () => {
  const info = current()
  info.liveState!.params = { RecordAudio: true }
  info.liveState!.services!.deviceState = { started: true }
  expect(render(info)).toContain('Recording audio on the device')
  info.liveState!.services!.deviceState = { started: false }
  expect(render(info)).not.toContain('Recording audio on the device')
  info.liveState!.services!.deviceState = { started: true }
  info.liveState!.receivedAt! -= 10000
  expect(render(info)).not.toContain('Recording audio on the device')
})

test('last connected describes how long ago the device reported', () => {
  const now = Date.UTC(2026, 11, 3, 12)
  expect(lastConnected({ connected: false, softwareUpdate: {} }, now)).toBe('Not connected')
  expect(lastConnected({ connected: false, softwareUpdate: {}, lastReportAt: now - 20000 }, now)).toBe('Last connected just now')
  expect(lastConnected({ connected: false, softwareUpdate: {}, lastReportAt: now - 12 * 60000 }, now)).toBe('Last connected 12 min ago')
  expect(lastConnected({ connected: false, softwareUpdate: {}, lastReportAt: now - 2 * 3600000 }, now)).toBe('Last connected 2 h ago')
})

test('Home shows the identified car, installed versions and branch', () => {
  const info = { ...current(), osVersion: '18.17', deviceType: 'v0', car: { brand: 'tesla', fingerprint: 'TESLA_MODEL_3' }, branch: 'master', commit: 'abcdef123456' }
  info.softwareUpdate.UpdaterLastFetchTime = '2026-12-03T10:15:00Z'
  const html = render(info)
  expect(html).toContain('<dt>VamOS</dt><dd>18.17</dd>')
  expect(html).toContain('<dt>Branch</dt><dd>master<span class="app-badge is-ok">Up to date</span></dd>')
  expect(html).not.toContain('<dt>Last check</dt>')
  expect(html).toContain('<dt>Car</dt><dd>Tesla Model 3</dd>')
  expect(render({ ...info, osVersion: undefined })).toContain('<dt>VamOS</dt><dd>Not reported</dd>')
  info.softwareUpdate.UpdaterProgress = null
  info.softwareUpdate.UpdaterState = 'downloading...'
  const indeterminateHtml = render(info)
  expect(indeterminateHtml).toContain('<span class="app-badge is-info">Updating</span>')
  expect(indeterminateHtml).not.toContain('0%')
  info.softwareUpdate.UpdaterProgress = 42
  expect(render(info)).toContain('Updating 42%')
})


test('Home shows the connected network name and fresh device readings', () => {
  const info = current()
  info.networkName = 'Garage Wi-Fi'
  info.liveState!.services!.deviceState.cpuTempC = [47.1, 52.3, 50.8]
  info.liveState!.services!.peripheralState = { voltage: 12845 }
  const html = render(info)
  expect(html).toContain('<dt>Device temperature</dt><dd>52 °C</dd>')
  expect(html).toContain('<dt>Supply voltage</dt><dd>12.8 V</dd>')
  expect(html).toContain('<dt>Network</dt><dd>Garage Wi-Fi</dd>')
  expect(render({ ...info, networkName: 'LAN' })).toContain('<dt>Network</dt><dd>LAN</dd>')
  expect(render({ ...info, connected: false })).toContain('<dt>Network</dt><dd>—</dd>')
  expect(render({ ...info, connected: false })).toContain('<dt>Supply voltage</dt><dd>—</dd>')
})

test('Home without software shows no program rows, personality or update status', () => {
  const info: DeviceHomeInfo = { connected: true, softwareUpdate: {}, stack: null, features: deviceFeatures({ permissions: FULL_PERMISSIONS, os: { version: '18.17', methods: [] }, stack: null }), osVersion: '18.17', liveState: { receivedAt: Date.now() } }
  const html = render(info)
  expect(html).toContain('<dt>Software</dt><dd>None</dd>')
  expect(html).toContain('<dt>VamOS</dt><dd>18.17</dd>')
  expect(html).not.toContain('Driving personality')
  expect(html).not.toContain('<dt>Car</dt>')
  expect(html).not.toContain('Up to date')
  expect(html).not.toContain('Supply voltage')
})

test('Home while offline or starting installed software keeps personality, car, temperature, voltage and Offline badge', () => {
  const offline: DeviceHomeInfo = { connected: false, softwareUpdate: {}, features: deviceFeatures(undefined), osVersion: '18.17', version: '0.11.2', branch: 'master' }
  const offlineHtml = render(offline, null)
  expect(offlineHtml).toContain('Driving personality')
  expect(offlineHtml.match(/aria-pressed="false" disabled=""/g)).toHaveLength(3)
  expect(offlineHtml).toContain('<dt>Car</dt><dd>Not identified</dd>')
  expect(offlineHtml).toContain('<dt>Branch</dt><dd>master<span class="app-badge ">Offline</span></dd>')
  expect(offlineHtml).toContain('<dt>openpilot</dt><dd>0.11.2</dd>')
  expect(offlineHtml).toContain('<dt>Device temperature</dt><dd>—</dd>')
  expect(offlineHtml).toContain('<dt>Supply voltage</dt><dd>—</dd>')

  const starting: DeviceHomeInfo = {
    connected: true,
    softwareUpdate: {},
    stack: { url: 'https://github.com/asiusai/openpilot', branch: 'master', name: null },
    features: deviceFeatures({ permissions: FULL_PERMISSIONS, os: { version: '18.18', methods: [] }, stack: { url: 'https://github.com/asiusai/openpilot', branch: 'master', name: null, methods: [] } }),
    osVersion: '18.18',
    liveState: { receivedAt: Date.now() },
  }
  const startingHtml = render(starting, null)
  expect(startingHtml).toContain('Driving personality')
  expect(startingHtml.match(/aria-pressed="false" disabled=""/g)).toHaveLength(3)
  expect(startingHtml).toContain('<dt>Car</dt>')
  expect(startingHtml).toContain('<dt>Device temperature</dt><dd>—</dd>')
  expect(startingHtml).toContain('<dt>Supply voltage</dt><dd>—</dd>')
  expect(startingHtml).not.toContain('Up to date')
})

test('Home shows no busy card and keeps its controls enabled while the device is busy', () => {
  const info = current()
  info.softwareUpdate.UpdateAvailable = 1
  const html = render(info)
  expect(html).not.toContain('busy')
  expect(html).toMatch(/<button type="button" class="[^"]*">Install &amp; restart/)
})

test('Home names the installed repository and program', () => {
  const html = render(current())
  expect(html).toContain('<dt>Software</dt><dd>owner/program</dd>')
  expect(html).toContain('<dt>openpilot</dt><dd>0.11.2</dd>')
})
