import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { DrivingIndicators } from './driving-indicators.tsx'

test('shared live and recorded indicators show measured steering, torque, confidence and takeover', () => {
  const html = renderToStaticMarkup(<DrivingIndicators state="overriding" steeringAngle={12} torque={-0.8} confidence={0.6} criticalWheel />)
  expect(html).toContain('rotate(-12deg)')
  expect(html).toContain('wheel_critical.png')
  expect(html).toContain('Take control')
  expect(html).toContain('aria-label="Steering torque"')
  expect(html).toContain('aria-label="Driving confidence 60%"')
  expect(html).toContain('in-car-ball-override')
})

test('missing or stale recorded telemetry cannot look engaged or invent torque and confidence', () => {
  const stale = renderToStaticMarkup(<DrivingIndicators state="unavailable" steeringAngle={12} torque={0.8} confidence={0.6} />)
  expect(stale).not.toContain('Openpilot engaged')
  expect(stale).not.toContain('Steering torque')
  expect(stale).toContain('Confidence unavailable')
  const missing = renderToStaticMarkup(<DrivingIndicators state="engaged" />)
  expect(missing).not.toContain('Steering torque')
  expect(missing).toContain('Confidence unavailable')
})
