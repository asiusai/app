import { expect, test } from 'bun:test'
import { inspectRouteLog, routeLogFrame } from './route-log.ts'
import { LogReader } from './log-reader/index.ts'

async function* events(values: unknown[]) {
  yield* values
}
const ns = (seconds: number) => String(Math.round(seconds * 1e9))
const model = (time: number) => ({ LogMonoTime: ns(time + 0.02), Valid: true, ModelV2: { TimestampEof: ns(time), Position: { X: [0, 10], Y: [0, 0], Z: [0, 0] } } })

test('current cereal monitoring messages decode from their wire layout', async () => {
  // Serialized by pycapnp from openpilot/cereal/log.capnp: vision, RHD, distracted,
  // alert level three, face detected, awareness 80%, pitch 0.125 and yaw -0.25.
  const bytes = Buffer.from('AAAAABAAAAAAAAAAAgABAADKmjsAAAAAlQAAAAAAAAAAAAAAAgADAAgAAAADAAEAAAAAAAAAAAAAAAAAAAAAAAQAAAABAAIAAAAAAAAAAABQAwAAAAAAAAAAAAAAAAAAAAAAAAIAAgAAAAA+AACAvgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64')
  const log = await inspectRouteLog(LogReader(new Blob([bytes]).stream()))
  expect(log.truncated).toBe(false)
  expect(log.stateFrames?.[0].monitoring).toEqual({ activePolicy: 'vision', isRHD: true, alertLevel: 'three', visionPolicyState: { faceDetected: true, isDistracted: true, awarenessPercent: 80, pose: { pitch: 0.125, yaw: -0.25 } } })
})

test('preview and full logs retain cruise and monitoring but expire stale values', async () => {
  for (const full of [false, true]) {
    const log = await inspectRouteLog(
      events([
        { LogMonoTime: ns(1), CarState: { VEgo: 20, VCruiseCluster: 90 } },
        { LogMonoTime: ns(1.01), DriverMonitoringState: { ActivePolicy: 1, IsRHD: false, VisionPolicyState: { FaceDetected: true, AwarenessPercent: 100 } } },
        { LogMonoTime: ns(1.1), SelfdriveState: { Enabled: true } },
        { LogMonoTime: ns(2.2), SelfdriveState: { Enabled: false } },
        { LogMonoTime: ns(2.3), CarState: { VEgo: 0, VCruiseCluster: 255 } },
      ]),
      undefined,
      false,
      false,
      full,
    )
    const frames = full ? log.stateFrames! : log.frames
    expect(frames.find((frame) => frame.time === 1.1)?.cruise).toBe(90)
    expect(frames.find((frame) => frame.time === 1.1)?.monitoring?.visionPolicyState?.faceDetected).toBe(true)
    expect(frames.find((frame) => frame.time === 2.2)?.monitoring).toBeUndefined()
    expect(frames.find((frame) => frame.time === 2.2)?.cruise).toBeUndefined()
    expect(frames.at(-1)?.cruise).toBeUndefined()
  }
})

test('recorded monitoring keeps the reported alert stage for overlay colors', async () => {
  for (const [level, name] of ['none', 'one', 'two', 'three'].entries()) {
    const log = await inspectRouteLog(events([{ LogMonoTime: ns(1), DriverMonitoringState: { ActivePolicy: 1, AlertLevel: level, VisionPolicyState: { FaceDetected: true } } }]))
    expect(log.stateFrames?.[0].monitoring?.alertLevel).toBe(name)
  }
})

test('real recorded cereal messages parse without selecting an unrelated union field', async () => {
  const log = await inspectRouteLog(LogReader(Bun.file(new URL('../public/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst', import.meta.url)).stream()))
  expect(log.truncated).toBe(false)
  expect(log.frames.length).toBeGreaterThan(300)
  expect(log.frames.at(-1)?.calibration?.rpyCalib).toHaveLength(3)
  expect(log.frames.at(-1)?.roadSensor).toBe('os04c10')
  expect(log.frames.at(-1)?.model?.laneLines).toHaveLength(4)
}, 30_000)

test('small uploaded logs reconstruct the recorded polynomial trajectory without inventing lanes', async () => {
  const log = await inspectRouteLog(events([{ LogMonoTime: ns(12), DrivingModelData: { Path: { XCoefficients: [0, 10], YCoefficients: [1, 0, 0.1], ZCoefficients: [0] } } }]))
  expect(log.frames[0].compact).toBe(true)
  expect(log.frames[0].model?.position.x.at(-1)).toBe(100)
  expect(log.frames[0].model?.position.y.at(-1)).toBe(11)
  expect(log.frames[0].model?.laneLines).toEqual([])
})

test('recorded overlays use encoder timestamps, preserve camera calibration, and hide across gaps', async () => {
  const log = await inspectRouteLog(
    events([
      { InitData: { DeviceType: 8 } },
      { RoadCameraState: { TimestampEof: ns(100.1), Sensor: 3 } },
      { LiveCalibration: { CalStatus: 1, RpyCalib: [0, 0, 0], WideFromDeviceEuler: [0, 0.04, 0], Height: [1.22] } },
      { RoadEncodeIdx: { TimestampEof: ns(100.5), SegmentId: 10 } },
      { LogMonoTime: ns(100.1), CarState: { VEgo: 20 } },
      model(100.2),
      model(101),
    ]),
  )
  expect(log.origins.road).toBe(100)
  expect(routeLogFrame(log, 'road', 0.2)?.speed).toBe(72)
  expect(routeLogFrame(log, 'road', 0.2)?.roadSensor).toBe('os04c10')
  expect(routeLogFrame(log, 'road', 0.2)?.calibration?.deviceType).toBe('v0')
  expect(routeLogFrame(log, 'road', 0.2)?.model?.position.x).toEqual([0, 10])
  expect(routeLogFrame(log, 'road', 0.1)?.speed).toBe(72)
  expect(routeLogFrame(log, 'road', 0.1)?.model).toBeUndefined()
  expect(routeLogFrame(log, 'road', 0.8)).toBeUndefined()
  expect(routeLogFrame(log, 'wideRoad', 0.2)).toBeUndefined()
  expect(routeLogFrame(log, 'road', 1)?.time).toBe(101)
  expect(routeLogFrame(log, 'road', 0.2)?.time).toBe(100.2)
})

test('recorded driving indicators use measured steering, output torque and model confidence, then expire', async () => {
  const sample = model(10.2)
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(10), CarState: { VEgo: 20, SteeringAngleDeg: 12 } },
      { LogMonoTime: ns(10), CarOutput: { ActuatorsOutput: { Torque: 0.3 } } },
      { LogMonoTime: ns(10), SelfdriveState: { Enabled: true, State: 4, AlertSize: 2, AlertHudVisual: 2 } },
      { ...sample, ModelV2: { ...sample.ModelV2, Meta: { DisengagePredictions: { BrakeDisengageProbs: [0.1, 0.2], SteerOverrideProbs: [0.25] } } } },
      model(11.2),
    ]),
  )
  expect(log.frames[0]).toMatchObject({ steeringAngle: 12, torque: -0.3, enabled: true, overriding: true, criticalWheel: true })
  expect(log.frames[0].confidence).toBeCloseTo(0.6)
  expect(log.frames[1]).toMatchObject({ steeringAngle: undefined, torque: undefined, enabled: undefined, criticalWheel: undefined, confidence: undefined })
})

test('invalid calibration cannot draw a projected path', async () => {
  const log = await inspectRouteLog(events([{ LiveCalibration: { CalStatus: 0, RpyCalib: [0, 0, 0] } }, model(10)]))
  expect(log.frames[0].calibration?.rpyCalib).toEqual([])
})

test('an incomplete log preserves complete messages and cancellation stops parsing', async () => {
  async function* truncated() {
    yield model(10)
    throw new Error('truncated')
  }
  const log = await inspectRouteLog(truncated())
  expect(log.truncated).toBe(true)
  expect(log.frames).toHaveLength(1)
  const abort = new AbortController()
  abort.abort()
  await expect(inspectRouteLog(events([model(10)]), abort.signal)).rejects.toThrow()
})

test('qlogs keep basic overlays and both alert lines, but never lanes or confidence', async () => {
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(10), QRoadEncodeIdx: { TimestampEof: ns(10), SegmentId: 0 } },
      { LogMonoTime: ns(10.1), CarState: { VEgo: 10, SteeringAngleDeg: 5 } },
      { LogMonoTime: ns(10.2), SelfdriveState: { Enabled: true, AlertSize: 3, AlertStatus: 2, AlertText1: 'Take control', AlertText2: 'System unavailable' } },
      model(10.3),
    ]),
    undefined,
    false,
    false,
    false,
  )
  const frame = routeLogFrame(log, 'road', 0.25)!
  expect(frame.speed).toBe(36)
  expect(frame.alert).toBe('Take control\nSystem unavailable')
  expect(frame.alertSeverity).toBe('critical')
  expect(frame.model).toBeUndefined()
  expect(frame.confidence).toBeUndefined()
  expect(routeLogFrame(log, 'road', 2)).toBeUndefined()
})

test('rlog alerts and speed remain available when modeld produced no model frames', async () => {
  const log = await inspectRouteLog(
    events([
      { LogMonoTime: ns(10), RoadEncodeIdx: { TimestampEof: ns(10), SegmentId: 0 } },
      { LogMonoTime: ns(10.1), CarState: { VEgo: 5 } },
      { LogMonoTime: ns(10.2), SelfdriveState: { Enabled: false, AlertSize: 3, AlertStatus: 2, AlertText1: 'Model unavailable', AlertText2: 'Take control' } },
    ]),
  )
  expect(log.source).toBe('rlog')
  const frame = routeLogFrame(log, 'road', 0.25)!
  expect(frame.speed).toBe(18)
  expect(frame.alert).toBe('Model unavailable\nTake control')
  expect(frame.enabled).toBe(false)
  expect(frame.model).toBeUndefined()
})

test('the recorded IsMetric parameter sets the speed unit; a missing value stays unknown', async () => {
  const params = (entries: unknown[]) => events([{ LogMonoTime: ns(1), InitData: { DeviceType: 8, Params: { Entries: entries } } }])
  expect((await inspectRouteLog(params([{ Key: 'IsMetric', Value: '0' }]))).metric).toBe(false)
  expect((await inspectRouteLog(params([{ Key: 'IsMetric', Value: '1' }]))).metric).toBe(true)
  expect((await inspectRouteLog(params([{ Key: 'IsRhdDetected', Value: '1' }]))).metric).toBeUndefined()
  expect((await inspectRouteLog(LogReader(Bun.file(new URL('../public/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst', import.meta.url)).stream()))).metric).toBeUndefined()
}, 30_000)

test('the recorded RecordFront parameter says whether cabin video exists', async () => {
  const params = (entries: unknown[]) => events([{ LogMonoTime: ns(1), InitData: { DeviceType: 8, Params: { Entries: entries } } }])
  expect((await inspectRouteLog(params([{ Key: 'RecordFront', Value: '1' }]))).recordFront).toBe(true)
  expect((await inspectRouteLog(params([{ Key: 'RecordFront', Value: '0' }]))).recordFront).toBe(false)
  expect((await inspectRouteLog(params([{ Key: 'IsMetric', Value: '1' }]))).recordFront).toBe(false)
  expect((await inspectRouteLog(events([{ LogMonoTime: ns(1), InitData: { DeviceType: 8 } }]))).recordFront).toBeUndefined()
})

test('hand line breaks inside an alert line stay on one line', async () => {
  const log = await inspectRouteLog(events([{ LogMonoTime: ns(1), SelfdriveState: { Enabled: false, AlertSize: 3, AlertText1: 'Reverse\nGear', AlertText2: '', AlertStatus: 1 } }]), undefined, false, false, false)
  expect(log.frames.at(-1)?.alert).toBe('Reverse Gear')
  const two = await inspectRouteLog(events([{ LogMonoTime: ns(1), SelfdriveState: { Enabled: true, AlertSize: 2, AlertText1: 'Take Control', AlertText2: 'Steering limit\nexceeded', AlertStatus: 2 } }]), undefined, false, false, false)
  expect(two.frames.at(-1)?.alert).toBe('Take Control\nSteering limit exceeded')
})
