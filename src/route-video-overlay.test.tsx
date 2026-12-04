import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { RouteVideoOverlay, routeDrivingTone } from './route-video-overlay.tsx'

test('summary alerts do not show monitoring before the overlay log loads', () => {
  const frame = { time: 8, alert: 'Warning' }
  const loading = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} telemetryLoaded={false} />)
  expect(loading).toContain('Warning')
  expect(loading).not.toContain('route-driver-monitoring')
  expect(loading).not.toContain('route-driving-indicators')
  const loaded = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} telemetryLoaded />)
  expect(loaded).not.toContain('route-driver-monitoring')
  expect(loaded).not.toContain('dm_person.png')
})

test('recorded monitoring requires a valid sample, and shows an empty circle only for confirmed face absence', () => {
  for (const monitoring of [undefined, { activePolicy: 'wheeltouch', visionPolicyState: { faceDetected: true } }, { activePolicy: 'vision' }]) {
    const html = renderToStaticMarkup(<RouteVideoOverlay frame={{ time: 0, monitoring }} camera="road" width={1928} height={1208} />)
    expect(html).not.toContain('route-driver-monitoring')
  }
  const frame = { time: 0, monitoring: { activePolicy: 'vision', visionPolicyState: { faceDetected: false } } }
  const html = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} />)
  expect(html).toContain('route-driver-monitoring')
  expect(html).toContain('Face not detected')
  expect(html).not.toContain('dm_person.png')
  expect(html).not.toContain('driver-monitoring-cone')
  expect(renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} telemetryLoaded={false} />)).not.toContain('route-driver-monitoring')
})

test('recorded overlay shares speed and monitoring displays, hides the wheel, and gates cruise on engagement', () => {
  const frame = { time: 0, speed: 72, cruise: 90, enabled: true, criticalWheel: true, torque: 0.2, monitoring: { activePolicy: 'vision', isRHD: false, visionPolicyState: { faceDetected: true, awarenessPercent: 100 } } }
  const html = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} />)
  expect(html).toContain('Speed: 72 km/h')
  expect(html).toContain('Cruise set speed: 90 km/h')
  expect(html).toContain('Driver attentive')
  expect(html).toContain('Steering torque')
  expect(html).not.toContain('fill="#909090"')
  expect(html).not.toContain('wheel')
  expect(html).not.toContain('in-car-confidence')
  const manual = renderToStaticMarkup(<RouteVideoOverlay frame={{ ...frame, enabled: false }} camera="road" width={1928} height={1208} />)
  expect(manual).not.toContain('Cruise set speed')
  expect(manual).toContain('Driver attentive')
})

test('cabin shows loaded speed and monitoring without road driving graphics', () => {
  const frame = { time: 0, speed: 72, cruise: 90, enabled: true, torque: 0.2, monitoring: { activePolicy: 'vision', visionPolicyState: { faceDetected: true, awarenessPercent: 100 } } }
  const html = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="driver" width={1928} height={1208} />)
  expect(html).toContain('Speed: 72 km/h')
  expect(html).toContain('Cruise set speed: 90 km/h')
  expect(html).toContain('Driver attentive')
  expect(html).not.toContain('route-driving-indicators')
  const loading = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="driver" width={1928} height={1208} telemetryLoaded={false} />)
  expect(loading).not.toContain('home-speed')
  expect(loading).not.toContain('route-driver-monitoring')
})

test('recorded speed uses the recorded unit, and alerts show both lines in the Home banner', () => {
  const frame = { time: 0, speed: 100, cruise: 120, enabled: true, metric: false, alert: 'Take Control\nSteering limit exceeded', alertSeverity: 'critical' as const }
  const html = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} />)
  expect(html).toContain('Speed: 62 mph')
  expect(html).toContain('Cruise set speed: 75 mph')
  expect(html).toContain('home-driving-alert alert-error')
  expect(html).toContain('<strong>Take Control</strong><small>Steering limit exceeded</small>')
  expect(renderToStaticMarkup(<RouteVideoOverlay frame={{ ...frame, metric: undefined }} camera="road" width={1928} height={1208} />)).toContain('Speed: 100 km/h')
})

test('the border shows alerts first, then engagement', () => {
  expect(routeDrivingTone(undefined)).toBeUndefined()
  expect(routeDrivingTone({ time: 0, enabled: false })).toBeUndefined()
  expect(routeDrivingTone({ time: 0, enabled: true })).toBe('engaged')
  expect(routeDrivingTone({ time: 0, enabled: true, alert: 'Warning', alertSeverity: 'warning' })).toBe('warning')
  expect(routeDrivingTone({ time: 0, enabled: true, alert: 'Take Control', alertSeverity: 'critical' })).toBe('error')
})

test('the monitoring icon toggles the cabin camera only when one exists', () => {
  const frame = { time: 0, monitoring: { activePolicy: 'vision' as const, visionPolicyState: { faceDetected: true } } }
  expect(renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} />)).not.toContain('Show cabin camera')
  const toggle = renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="road" width={1928} height={1208} driverCamera={{ active: false, onToggle: () => {} }} />)
  expect(toggle).toContain('aria-label="Show cabin camera"')
  expect(renderToStaticMarkup(<RouteVideoOverlay frame={frame} camera="driver" width={1928} height={1208} driverCamera={{ active: true, onToggle: () => {} }} />)).toContain('Show the previous camera')
})
