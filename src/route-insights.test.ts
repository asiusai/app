import { expect, test } from 'bun:test'
import { LogReader } from './log-reader/index.ts'
import { compactSignal, readRouteInsights, signalAt } from './route-insights.ts'
import { demoPublicFiles } from './demo/public-files.ts'

async function* events(values: unknown[]) {
  yield* values
}
const ns = (time: number) => String(Math.round(time * 1e9))

test('graphs use segment video time and retain measurement units', async () => {
  const log = await readRouteInsights(
    events([
      { LogMonoTime: ns(100), InitData: { Version: '0.10.3', GitBranch: 'master', GitCommit: 'abc123456789abcdef', DeviceType: 8 } },
      { LogMonoTime: ns(101), CarParams: { CarFingerprint: 'TOYOTA_PRIUS', Brand: 'toyota', CarVin: 'private', OpenpilotLongitudinalControl: true } },
      { LogMonoTime: ns(110), RoadEncodeIdx: { TimestampEof: ns(110), SegmentId: 200 } },
      { LogMonoTime: ns(110), CarState: { CanValid: true, VEgo: 10, AEgo: -1, VCruiseCluster: 80, BrakePressed: true, GasPressed: false, GearShifter: 2, LeftBlinker: true, SteeringAngleDeg: -12, CanErrorCounter: 3 } },
      { LogMonoTime: ns(110), PeripheralState: { Voltage: 13800 } },
      { LogMonoTime: ns(110), DeviceState: { CpuTempC: [42, 49], GpuTempC: [47], CpuUsagePercent: [10, 20], GpuUsagePercent: 30 } },
      { LogMonoTime: ns(110), DriverMonitoringState: { ActivePolicy: 1, VisionPolicyState: { FaceDetected: true, IsDistracted: false } } },
    ]),
    2,
  )
  expect(log.series.speed).toEqual([[130, 36]])
  expect(log.series.voltage).toEqual([[130, 13.8]])
  expect(log.series.cpuTemperature).toEqual([[130, 49]])
  expect(log.series.cpuLoad).toEqual([[130, 15]])
  expect(log.series.gpuLoad).toEqual([[130, 30]])
  expect(log.series.brake).toEqual([[130, 1]])
  expect(log.series.focus).toEqual([[130, 2]])
  expect(JSON.stringify(log)).not.toContain('private')
})

test('fan graphs separate measured RPM from target percentage and retain missing or invalid samples as gaps', async () => {
  const log = await readRouteInsights(
    events([
      { LogMonoTime: ns(100), DeviceState: { FanSpeedPercentDesired: 40 }, PeripheralState: { FanSpeedRpm: 3200 } },
      { LogMonoTime: ns(101), DeviceState: { FanSpeedPercentDesired: 0 }, PeripheralState: { FanSpeedRpm: 0 } },
      { LogMonoTime: ns(102), DeviceState: {}, PeripheralState: {} },
      { LogMonoTime: ns(103), DeviceState: { FanSpeedPercentDesired: 101 }, PeripheralState: { FanSpeedRpm: -1 } },
      { LogMonoTime: ns(104), Valid: false, DeviceState: { FanSpeedPercentDesired: 50 }, PeripheralState: { FanSpeedRpm: 4000 } },
    ]),
    0,
  )
  expect(log.series.fanTarget).toEqual([
    [0, 40],
    [1, 0],
    [2, null],
  ])
  expect(log.series.fanSpeed).toEqual([
    [0, 3200],
    [1, 0],
    [2, null],
  ])
})

test('unavailable GPU counters remain gaps and idle remains zero', async () => {
  const log = await readRouteInsights(
    events([
      { LogMonoTime: ns(100), DeviceState: { GpuUsagePercent: -1 } },
      { LogMonoTime: ns(101), DeviceState: { GpuUsagePercent: 0 } },
      { LogMonoTime: ns(102), DeviceState: { GpuUsagePercent: 43 } },
      { LogMonoTime: ns(103), DeviceState: { GpuUsagePercent: 101 } },
    ]),
    0,
  )
  expect(log.series.gpuLoad).toEqual([
    [0, null],
    [1, 0],
    [2, 43],
    [3, null],
  ])
})

test('invalid, missing, and inactive monitoring remain gaps; zero remains a real measurement', async () => {
  const log = await readRouteInsights(
    events([
      { LogMonoTime: ns(100), CarState: { CanValid: true, VEgo: 0 } },
      { LogMonoTime: ns(100.5), Valid: false, CarState: { VEgo: 25, BrakePressed: false } },
      { LogMonoTime: ns(101), DriverMonitoringState: { ActivePolicy: 0, VisionPolicyState: { FaceDetected: false } } },
      { LogMonoTime: ns(101.5), DriverMonitoringState: { ActivePolicy: 1, VisionPolicyState: { FaceDetected: false } } },
      { LogMonoTime: ns(102), DriverMonitoringState: { ActivePolicy: 1, VisionPolicyState: { FaceDetected: true, IsDistracted: true } } },
      { LogMonoTime: ns(102.5), Valid: false, DriverMonitoringState: { ActivePolicy: 1, VisionPolicyState: { FaceDetected: false } } },
    ]),
    0,
  )
  expect(signalAt(log.series.speed, 0)).toBe(0)
  expect(signalAt(log.series.speed, 0.5)).toBeUndefined()
  expect(signalAt(log.series.canFault, 0.5)).toBeUndefined()
  expect(signalAt(log.series.brake, 0)).toBeUndefined()
  expect(log.series.focus).toEqual([
    [1, null],
    [1.5, 0],
    [2, 1],
    [2.5, null],
  ])
  expect(signalAt([[0, 12]], 4)).toBeUndefined()
})

test('graph reduction preserves spikes, zeros and explicit gaps', () => {
  const points = compactSignal([
    [0, 1],
    [0.01, 0],
    [0.02, 100],
    [0.03, 1],
    [0.04, null],
    [0.05, 3],
  ])
  expect(points).toContainEqual([0.01, 0])
  expect(points).toContainEqual([0.02, 100])
  expect(points).toContainEqual([0.04, null])
  expect(signalAt(points, 0.045)).toBeUndefined()
})

test('real route log yields graphs without retaining raw CAN or model payloads', async () => {
  const log = await readRouteInsights(LogReader(new Blob([await demoPublicFiles.bytes('0/rlog.zst')]).stream()), 0)
  expect(log.truncated).toBe(false)
  expect(log.series.speed.length).toBeGreaterThan(20)
  expect(log.series.speed[0][0]).toBeLessThan(1)
  expect(log.series.speed.at(-1)![0]).toBeGreaterThan(10)
  expect(JSON.stringify(log).length).toBeLessThan(600000)
}, 30000)

test('model graphs use capture time, explicit prediction horizons, SI units, and valid probabilities', async () => {
  const model = {
    TimestampEof: ns(101),
    Action: { DesiredAcceleration: -0.2, DesiredCurvature: 0.002, ShouldStop: false },
    Velocity: { T: [0, 2], X: [10, 20] },
    Acceleration: { T: [0, 2], X: [-1, 1] },
    LaneLineProbs: [0, 0.8, 0.5, 0],
    RoadEdgeStds: [0, 0.4],
    LeadsV3: [{ Prob: 0.8, X: [30], V: [12] }],
    ModelExecutionTime: 0.03,
    FrameDropPerc: 0,
    Meta: { DesireState: [0, 0, 0, 0.3, 0.6], HardBrakePredicted: false, DisengagePredictions: { T: [2, 4], BrakeDisengageProbs: [0.2, 0.4], GasDisengageProbs: [0.1, 0.3], SteerOverrideProbs: [0.4, 0.6] } },
  }
  const result = await readRouteInsights(
    events([
      { LogMonoTime: ns(100), RoadEncodeIdx: { TimestampEof: ns(100), SegmentId: 0 } },
      { LogMonoTime: ns(101.05), ModelV2: model },
      { LogMonoTime: ns(101.05), DrivingModelData: { Action: { DesiredAcceleration: 99 } } },
      { LogMonoTime: ns(102.05), Valid: false, ModelV2: { ...model, TimestampEof: ns(102) } },
      { LogMonoTime: ns(103.05), ModelV2: { ...model, TimestampEof: ns(103), Velocity: { T: [], X: [10] }, LeadsV3: [{ Prob: 0.1, X: [100], V: [50] }], LaneLineProbs: [0, -1, 2, 0] } },
    ]),
    0,
  )
  expect(result.series.modelSpeed1s).toEqual([
    [1, 54],
    [2, null],
  ])
  expect(signalAt(result.series.modelAcceleration1s, 1)).toBe(0)
  expect(signalAt(result.series.modelCurvature, 1)).toBe(2)
  expect(signalAt(result.series.laneLeft, 1)).toBe(80)
  expect(signalAt(result.series.edgeLeft, 1)).toBe(0)
  expect(signalAt(result.series.modelLeadDistance, 1)).toBe(30)
  expect(signalAt(result.series.modelLeadSpeed, 1)).toBeCloseTo(43.2)
  expect(signalAt(result.series.modelLeadDistance, 3)).toBeUndefined()
  expect(signalAt(result.series.laneRight, 3)).toBeUndefined()
  expect(signalAt(result.series.modelBrake2s, 1)).toBe(20)
  expect(signalAt(result.series.modelLaneChangeLeft, 1)).toBe(30)
  expect(signalAt(result.series.modelRuntime, 1)).toBe(30)
  expect(signalAt(result.series.modelFrameDrops, 1)).toBe(0)
  expect(signalAt(result.series.modelAcceleration, 1)).toBe(-0.2)
})

test('compact qlogs provide model action and lane confidence without full-log predictions', async () => {
  const result = await readRouteInsights(
    events([{ LogMonoTime: ns(100), DrivingModelData: { Action: { DesiredAcceleration: 1, DesiredCurvature: 0, ShouldStop: true }, LaneLineMeta: { LeftProb: 0.8, RightProb: 0.7 }, ModelExecutionTime: 0.025, FrameDropPerc: 2 } }]),
    0,
  )
  expect(signalAt(result.series.modelStop, 0)).toBe(1)
  expect(signalAt(result.series.laneRight, 0)).toBe(70)
  expect(signalAt(result.series.modelRuntime, 0)).toBe(25)
  expect(result.series.modelSpeed1s).toBeUndefined()
  expect(result.series.modelBrake2s).toBeUndefined()
})
