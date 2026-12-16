import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AppClient } from './app-client.ts'
import type { DeviceHomeInfo } from './device-home.tsx'
import { faceDetected, SetupFlow } from './onboarding.tsx'
import { ProgramOnboarding } from './device-methods.ts'

const content = ProgramOnboarding.parse({
  terms: { version: '1', title: 'Program terms', url: 'https://example.com/terms', items: ['Read the terms.'] },
  training: {
    version: '2',
    pages: [
      { id: 'intro', kind: 'info', title: 'Welcome', items: ['First fact.', 'Second fact.'], link: { label: 'More info', url: 'https://example.com/info' } },
      { id: 'check', kind: 'cabin-check', title: 'Camera check', items: ['Look ahead.'] },
      { id: 'data', kind: 'record-front', title: 'Camera data', items: ['Optional.'] },
    ],
  },
})
const status = (termsAccepted: boolean) => ({ termsVersion: '1', trainingVersion: '2', termsAccepted, trainingCompleted: false, complete: false })
const home = (face?: boolean): DeviceHomeInfo => ({
  connected: true,
  softwareUpdate: {},
  stack: { name: 'Program' },
  liveState: { receivedAt: Date.now(), services: face === undefined ? {} : { driverMonitoringState: { visionPolicyState: { faceDetected: face } } } },
})
const render = (props: { termsAccepted: boolean; page?: number; face?: boolean; networkConnected?: boolean }) =>
  renderToStaticMarkup(
    <SetupFlow
      client={{} as AppClient}
      device="device"
      status={status(props.termsAccepted)}
      home={home(props.face)}
      connected
      networkConnected={props.networkConnected ?? false}
      onChange={() => {}}
      content={content}
      initialPage={props.page}
    />,
  )

test('setup shows the program terms first, with their link and an accept checkbox', () => {
  const html = render({ termsAccepted: false })
  expect(html).toContain('Set up Program')
  expect(html).toContain('<h1>Program terms</h1>')
  expect(html).toContain('href="https://example.com/terms"')
  expect(html).toContain('I accept the Program terms.')
  expect(html).toMatch(/disabled=""[^>]*>Accept and continue/)
  expect(html).toContain('aria-label="Step 1 of 4"')
})

test('setup renders program pages in order without fixed program text', () => {
  const html = render({ termsAccepted: true })
  expect(html).toContain('<h1>Welcome</h1>')
  expect(html).toContain('<li>First fact.</li><li>Second fact.</li>')
  expect(html).toContain('href="https://example.com/info"')
  expect(html).not.toContain('>Back<')
  expect(html).not.toMatch(/openpilot|driving/i)
  const data = render({ termsAccepted: true, page: 2 })
  expect(data).toContain('Record cabin camera video')
  expect(data).toContain('Share data with Asius')
  expect(data).toContain('Lets Asius read your uploaded recordings.')
  expect(data).toMatch(/role="switch" aria-checked="false"[^>]*>.*?Share data with Asius/s)
  expect(data).toContain('Finish setup')
  expect(data).toContain('aria-label="Back"')
})

test('cabin check waits for a face, offers Skip, and falls back to the indicator without video', () => {
  const waiting = render({ termsAccepted: true, page: 1, face: false })
  expect(waiting).toContain('Face not detected')
  expect(waiting).toMatch(/disabled=""[^>]*>Next/)
  expect(waiting).toContain('Skip this check')
  expect(waiting).not.toContain('Live view')
  const detected = render({ termsAccepted: true, page: 1, face: true })
  expect(detected).toContain('setup-camera is-detected')
  expect(detected).toContain('Face detected')
})

test('openpilot setup includes the Device lights guide before the cabin check', () => {
  const html = renderToStaticMarkup(
    <SetupFlow
      client={{} as AppClient}
      device="device"
      status={status(true)}
      home={{ ...home(false), stack: { name: 'openpilot' } }}
      connected
      networkConnected={false}
      onChange={() => {}}
      content={content}
      initialPage={1}
    />,
  )
  expect(html).toContain('<h1>Device lights</h1>')
  expect(html).toContain('device-lights is-green')
  expect(html).toContain('device-lights is-comet-blue')
  expect(html).toContain('device-lights is-blink-orange')
  expect(html).toContain('device-lights is-blink-red')
  expect(html).toContain('device-lights is-purple')
})

test('face detection uses only fresh live state', () => {
  expect(faceDetected(home(true))).toBe(true)
  expect(faceDetected(home(false))).toBe(false)
  expect(faceDetected(home())).toBeUndefined()
  expect(faceDetected({ ...home(true), connected: false })).toBeUndefined()
  const stale = home(true)
  stale.liveState!.receivedAt! -= 6000
  expect(faceDetected(stale)).toBeUndefined()
})
