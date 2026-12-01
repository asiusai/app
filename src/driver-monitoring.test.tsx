import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { HomeDriverMonitoring } from './driver-monitoring.tsx'

const state = { activePolicy: 'vision', isRHD: false, visionPolicyState: { faceDetected: true, awarenessPercent: 100, pose: { pitch: 0.1, yaw: 0.2 } } }

test('Home renders monitoring directly from the live snapshot without video or an RPC client', () => {
  expect(renderToStaticMarkup(<HomeDriverMonitoring active state={state} />)).toContain('Driver attentive')
  const missingFace = { ...state, visionPolicyState: { ...state.visionPolicyState, faceDetected: false } }
  const missing = renderToStaticMarkup(<HomeDriverMonitoring active state={missingFace} />)
  expect(missing).toContain('Face not detected')
  expect(missing).toContain('dm_background.png')
  expect(missing).not.toContain('dm_person.png')
  expect(missing).not.toContain('driver-monitoring-cone')
})

test('Home hides monitoring for offroad, expired, missing or inactive monitoring data', () => {
  expect(renderToStaticMarkup(<HomeDriverMonitoring active={false} state={state} />)).toBe('')
  for (const unavailable of [undefined, null, {}, { activePolicy: 'vision' }, { ...state, activePolicy: 'wheeltouch' }]) {
    expect(renderToStaticMarkup(<HomeDriverMonitoring active state={unavailable} />)).toBe('')
  }
})

test('monitoring color follows reported escalation instead of predicting alerts from awareness', () => {
  const distracted = { ...state, visionPolicyState: { ...state.visionPolicyState, isDistracted: true, awarenessPercent: 50 } }
  const clear = renderToStaticMarkup(<HomeDriverMonitoring active state={{ ...distracted, alertLevel: 'none' }} />)
  expect(clear).not.toContain('active distracted')
  for (const alertLevel of ['one', 'two']) {
    const html = renderToStaticMarkup(<HomeDriverMonitoring active state={{ ...distracted, alertLevel }} />)
    expect(html).toContain('active distracted')
    expect(html).toContain('Pay attention')
  }
  const critical = renderToStaticMarkup(<HomeDriverMonitoring active state={{ ...distracted, alertLevel: 'three' }} />)
  expect(critical).toContain('active critical')
  expect(critical).toContain('Disengage immediately')
})
