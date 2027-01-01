import { expect, test } from 'bun:test'
import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { InCarDisplay, nextFreshnessDelayMs } from './in-car.tsx'
import { nextLiveVideoFrame } from './device-view.tsx'
import { createDemoDisplay } from './demo/display.ts'
import { inspectRouteLog, routeLogFrame } from './route-log.ts'
import { LogReader } from './log-reader/index.ts'
import { parseInCarFrame } from './in-car-stream.ts'
import type { InCarFrame } from './in-car-stream.ts'
import { demoPublicFiles } from './demo/public-files.ts'

const frame: InCarFrame = {
  id: 1,
  type: 'inCarState',
  requestedAt: 100,
  state: {
    services: { deviceState: { started: true }, carState: { vEgo: 10 }, selfdriveState: { enabled: false }, driverMonitoringState: { activePolicy: 'vision', visionPolicyState: { faceDetected: true } } },
    alert: null,
    confidence: null,
    torque: null,
    camera: 'road',
    isMetric: true,
    alwaysOnDM: false,
    offroadAlerts: [],
  },
}
const render = (now: number, data: InCarFrame = frame) =>
  renderToStaticMarkup(<InCarDisplay frame={data} now={now} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={{ width: 1344, height: 760, camera: 'road', receivedAt: now }} />)

test('failed video shows the error and a retry button instead of an endless spinner', () => {
  const html = renderToStaticMarkup(<InCarDisplay now={200} status="" canvasRef={createRef()} onRetry={() => {}} videoStatus="Camera connection failed. Tap to retry." videoError />)
  expect(html).toContain('<small>Camera connection failed. Tap to retry.</small>')
  expect(html).toContain('aria-label="Reconnect live view"')
  expect(html).toContain('in-car-buffering is-error')
})

test('connection progress appears as text on touch devices', () => {
  const html = renderToStaticMarkup(<InCarDisplay now={200} status="" canvasRef={createRef()} onRetry={() => {}} videoStatus="Connecting camera" />)
  expect(html).toContain('<strong>Connecting camera</strong>')
  expect(html).not.toContain('is-error')
})

test('Home live view does not duplicate the Home driver indicator, speed and alerts', () => {
  const data = structuredClone(frame)
  data.state.alert = { alertText1: 'Pay attention', alertText2: 'Driver distracted', alertSize: 'mid', alertStatus: 'userPrompt' }
  const html = renderToStaticMarkup(<InCarDisplay frame={data} now={200} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={{ width: 1344, height: 760, camera: 'road', receivedAt: 200 }} />)
  expect(html).not.toContain('aria-label="Driver attentive"')
  expect(html).not.toContain('aria-label="Current speed"')
  expect(html).not.toContain('Driver distracted')
})

test('stale telemetry removes speed and engagement but keeps fresh camera frames visible', () => {
  const html = render(3000)
  expect(html).toContain('visibility:visible')
  expect(html).toContain('aria-label="Buffering live view"')
  expect(html).not.toContain('Reconnecting live data')
  expect(html).not.toContain('aria-label="Current speed"')
  expect(html).not.toContain('aria-label="Driver attentive"')
})

test('short telemetry gaps retain video without a reconnect message', () => {
  const html = render(1700)
  expect(html).toContain('visibility:visible')
  expect(html).not.toContain('aria-label="Buffering live view"')
})

test('a stalled camera shows a centered spinner while briefly retaining its last frame', () => {
  const html = renderToStaticMarkup(<InCarDisplay frame={frame} now={1700} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={{ width: 1344, height: 760, camera: 'road', receivedAt: 100 }} />)
  expect(html).toContain('visibility:visible')
  expect(html).toContain('aria-label="Buffering live view"')
  expect(html).not.toContain('Waiting for camera')
})

test('parked video does not recreate the removed device dashboard', () => {
  const data = structuredClone(frame)
  data.state.services.deviceState!.started = false
  const html = render(200, data)
  expect(html).toContain('Live road camera')
  expect(html).not.toContain('start the car')
  expect(html).not.toContain('<h1>openpilot</h1>')
})

test('live road and wide cameras render the calibrated modelV2 path and lanes', async () => {
  const log = await inspectRouteLog(LogReader(new Blob([await demoPublicFiles.bytes('0/rlog.zst')]).stream()))
  for (const camera of ['road', 'wideRoad', 'driver'] as const) {
    const recorded = routeLogFrame(log, camera, 5)
    const next = parseInCarFrame(await createDemoDisplay(1, recorded, camera), 1, 100)
    expect(next.state.services.modelV2).toEqual(recorded?.model)
    expect(next.state.services.extrinsicsCalibration?.rpyCalib).toEqual(recorded?.calibration?.rpyCalib)
    expect(next.state.services.extrinsicsCalibration?.height?.[0]).toBe(recorded?.calibration?.height)
    expect(next.state.services.narrowRoadCameraState?.sensor).toBe('os04c10')
    expect(next.state.services.wideRoadCameraState?.sensor).toBe('os04c10')
    const later = await createDemoDisplay(2, routeLogFrame(log, camera, 10), camera)
    expect(later.state.services.modelV2).not.toEqual(next.state.services.modelV2)
    const html = renderToStaticMarkup(<InCarDisplay frame={next} now={200} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={{ width: 1344, height: 760, camera, receivedAt: 200 }} />)
    expect(html.includes('<linearGradient')).toBe(camera !== 'driver')
    if (camera !== 'driver') expect((html.match(/<polygon/g) ?? []).length).toBeGreaterThanOrEqual(3)
  }
}, 30_000)

test('demo does not invent lane geometry when recorded data is missing', async () => {
  const next = await createDemoDisplay(1)
  expect(next.state.services.modelV2).toBeUndefined()
  expect(next.state.services.extrinsicsCalibration).toBeUndefined()
})

test('live lane lines remain available when disengaged, without an engaged trajectory', async () => {
  const data = structuredClone(frame)
  data.state.services.modelV2 = { position: { x: [10, 20, 30], y: [0, 0, 0], z: [0, 0, 0] }, laneLines: [{ x: [10, 20, 30], y: [1, 1, 1], z: [0, 0, 0] }], laneLineProbs: [1], roadEdges: [], roadEdgeStds: [] }
  data.state.services.extrinsicsCalibration = { calStatus: 'calibrated', rpyCalib: [0, 0, 0], wideFromDeviceEuler: [0, 0, 0] }
  data.state.services.narrowRoadCameraState = { sensor: 'os04c10' }
  const html = render(200, data)
  expect(html).toContain('<polygon points="')
  expect(html).not.toContain('aria-label="Openpilot engaged"')
  expect(html).not.toMatch(/<polygon points="[^"]+" fill="url/)
})

test('recovering from a >= 2500 ms video stall without telemetry un-hides video immediately and re-arms deadlines', () => {
  const lastFrameAt = { current: 0 }

  // First frame at t = 1000 renders visible and arms the 1250 ms freshness deadline.
  let videoFrame = nextLiveVideoFrame(undefined, 1344, 760, 'road', 1000, lastFrameAt.current)
  lastFrameAt.current = 1000
  expect(renderToStaticMarkup(<InCarDisplay now={1000} lastFrameAt={lastFrameAt} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={videoFrame} />)).toContain('visibility:visible')
  expect(nextFreshnessDelayMs(1000, undefined, lastFrameAt.current)).toBe(1250)

  // Normal un-stalled frame at t = 1050 keeps the exact same videoFrame object reference (zero extra renders).
  const normalNext = nextLiveVideoFrame(videoFrame, 1344, 760, 'road', 1050, lastFrameAt.current)
  expect(normalNext).toBe(videoFrame)
  lastFrameAt.current = 1050

  // After a >= 2500 ms stall with no telemetry, video hides and no freshness deadline remains armed.
  const stalledHtml = renderToStaticMarkup(<InCarDisplay now={3600} lastFrameAt={lastFrameAt} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={videoFrame} />)
  expect(stalledHtml).toContain('visibility:hidden')
  expect(nextFreshnessDelayMs(3600, undefined, lastFrameAt.current)).toBeUndefined()

  // When a frame arrives at t = 4000 with the same dimensions and camera, staleness is checked before
  // updating lastFrameAt so a fresh videoFrame is produced, immediately un-hiding video and re-arming timers.
  const recovered = nextLiveVideoFrame(videoFrame, 1344, 760, 'road', 4000, lastFrameAt.current)
  expect(recovered).not.toBe(videoFrame)
  expect(recovered).toEqual({ width: 1344, height: 760, camera: 'road', receivedAt: 4000 })
  videoFrame = recovered
  lastFrameAt.current = 4000

  const recoveredHtml = renderToStaticMarkup(<InCarDisplay now={4000} lastFrameAt={lastFrameAt} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={videoFrame} />)
  expect(recoveredHtml).toContain('visibility:visible')
  expect(nextFreshnessDelayMs(4000, undefined, lastFrameAt.current)).toBe(1250)
})

test('recovering from a 1.3-2.4 s video stall clears the buffering overlay immediately', () => {
  const lastFrameAt = { current: 1000 }
  const initial = nextLiveVideoFrame(undefined, 1344, 760, 'road', 1000, 0)
  const freshTelemetry = { ...frame, requestedAt: 2400 }

  // At t = 2500 (1500 ms since last frame), video is still visible but shows buffering.
  const stalledHtml = renderToStaticMarkup(<InCarDisplay frame={freshTelemetry} now={2500} lastFrameAt={lastFrameAt} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={initial} />)
  expect(stalledHtml).toContain('visibility:visible')
  expect(stalledHtml).toContain('aria-label="Buffering live view"')

  // Frame arriving at t = 2600 (1600 ms stall) produces a fresh videoFrame and clears buffering immediately.
  const recovered = nextLiveVideoFrame(initial, 1344, 760, 'road', 2600, lastFrameAt.current)
  expect(recovered).not.toBe(initial)
  expect(recovered.receivedAt).toBe(2600)
  lastFrameAt.current = 2600
  const recoveredHtml = renderToStaticMarkup(<InCarDisplay frame={freshTelemetry} now={2600} lastFrameAt={lastFrameAt} status="" canvasRef={createRef()} onRetry={() => {}} videoFrame={recovered} />)
  expect(recoveredHtml).toContain('visibility:visible')
  expect(recoveredHtml).not.toContain('aria-label="Buffering live view"')
})
