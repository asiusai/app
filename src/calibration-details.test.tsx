import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CalibrationDetails } from './calibration-details.tsx'

const data = { calStatus: 'calibrated', calPerc: 100, rpyCalib: [Math.PI / 180, -Math.PI / 90, 0], height: [1.23] }
const render = (value: unknown = data, connected = true, fresh = true) => renderToStaticMarkup(<CalibrationDetails data={value} connected={connected} fresh={fresh} />)

test('shows reported mounting angles in degrees and height in metres', () => {
  const html = render()
  for (const text of ['Calibrated', 'Roll', 'Pitch', 'Yaw', '1.0°', '-2.0°', '0.0°', '1.23 m']) expect(html).toContain(text)
  expect(html).not.toContain('<progress')
})

test('shows device-saved calibration until live readings arrive, and hides it when the device is stale or disconnected', () => {
  const saved = { ...data, calStatus: 'recalibrating', calPerc: 35 }
  const view = (live: unknown, connected: boolean, fresh: boolean) => renderToStaticMarkup(<CalibrationDetails data={live} savedData={saved} connected={connected} fresh={fresh} />)
  const parked = view(undefined, true, true)
  for (const text of ['Recalibrating · 35%', '1.23 m', '-2.0°']) expect(parked).toContain(text)
  expect(parked).not.toContain('settings-hint')
  const live = view({ ...data, height: [1.50] }, true, true)
  expect(live).toContain('1.50 m')
  expect(live).not.toContain('Last calibration saved')
  for (const html of [view(null, false, true), view(null, true, false)]) expect(html).not.toContain('1.23 m')
})

test('clears cached measurements on disconnect, stale telemetry, or missing service', () => {
  for (const html of [render(data, false), render(data, true, false), render(null)]) {
    expect(html).not.toContain('1.23 m')
    expect(html).not.toContain('Calibrated')
    expect(html).toContain('Unavailable')
  }
  expect(render(data, false)).toContain('Connect to the device')
  expect(render(data, true, false)).toContain('Waiting for current device data')
})

test('shows progress while calibrating and reports invalid calibration separately', () => {
  expect(render({ ...data, calStatus: 'recalibrating', calPerc: 42 })).toContain('Recalibrating · 42%')
  expect(render({ ...data, calStatus: 'uncalibrated', calPerc: 0 })).toContain('value="0"')
  const invalid = render({ ...data, calStatus: 'invalid' })
  expect(invalid).toContain('Invalid calibration')
  expect(invalid).not.toContain('<progress')
})

test('missing or malformed values never appear as zero or NaN', () => {
  for (const value of [{ calStatus: 'calibrated' }, { calStatus: 'unknown', calPerc: 101, rpyCalib: [NaN, Infinity, '0'], height: [0] }]) {
    const html = render(value)
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('0.0°')
    expect(html).not.toContain('<progress')
    expect(html).toContain('—')
  }
})
