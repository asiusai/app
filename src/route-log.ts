import type { OpenpilotModel, OverlayCalibration } from './openpilot-overlay/index.tsx'
import { smoothModels } from './openpilot-overlay/smooth.ts'
import type { InCarState } from './in-car-stream.ts'

export type RouteLogFrame = {
  time: number
  model?: OpenpilotModel
  compact?: boolean
  calibration?: Omit<OverlayCalibration, 'sensor'>
  roadSensor?: string
  wideSensor?: string
  speed?: number
  cruise?: number
  monitoring?: InCarState['services']['driverMonitoringState']
  enabled?: boolean
  overriding?: boolean
  alert?: string
  alertSeverity?: 'warning' | 'critical'
  steeringAngle?: number
  torque?: number
  confidence?: number
  criticalWheel?: boolean
  /** The recorded IsMetric setting. Absent means km/h. */
  metric?: boolean
}
export type RouteGpsPoint = { time: number; latitude: number; longitude: number; accuracy: number }
export type RouteTelemetry = { time: number; speed?: number; enabled?: boolean; overriding?: boolean; alert?: string; alertStatus?: number }
export type RouteLog = {
  source?: 'qlog' | 'rlog'
  metric?: boolean
  /** The recorded RecordFront parameter: whether cabin video was recorded. */
  recordFront?: boolean
  gps: RouteGpsPoint[]
  telemetry: RouteTelemetry[]
  startTime?: number
  frames: RouteLogFrame[]
  stateFrames?: RouteLogFrame[]
  origins: Partial<Record<'road' | 'wideRoad' | 'driver', number>>
  counts: Record<string, number>
  samples: Record<string, unknown>
  truncated: boolean
  messages?: Record<string, { time: number; value: unknown }[]>
}

// openpilot breaks full-screen alert lines by hand ("Reverse\nGear"). Only text 1 and text 2 make separate lines.
const alertText = (...texts: unknown[]) =>
  texts
    .map((text) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''))
    .filter(Boolean)
    .join('\n') || undefined
const numbers = (value: unknown): number[] => (Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? value : [])
const point = (value: any) => ({ x: numbers(value?.X), y: numbers(value?.Y), z: numbers(value?.Z) })
const seconds = (value: unknown) => {
  if (typeof value === 'bigint' || typeof value === 'number') return Number(value) / 1e9
  try {
    return Number(BigInt(String(value))) / 1e9
  } catch {
    return 0
  }
}
const SENSORS: Record<number, string> = { 1: 'ar0231', 2: 'ox03c10', 3: 'os04c10' }
const sensor = (value: number) => SENSORS[value]
const ALERT_LEVELS = ['none', 'one', 'two', 'three'] as const
const SUMMARY_ONLY_KINDS = new Set(['GpsLocationExternal', 'GpsLocation', 'InitData', 'CarState', 'SelfdriveState'])
const PLAYBACK_EXTRA_KINDS = new Set(['DeviceState', 'RoadCameraState', 'WideRoadCameraState', 'LiveCalibration', 'DriverMonitoringState', 'CarOutput'])
const FULL_ONLY_KINDS = new Set(['ModelV2', 'DrivingModelData'])
const SKIP_SAMPLE_KINDS = new Set(['Can', 'Sendcan', 'RoadCameraState', 'WideRoadCameraState', 'DriverCameraState', 'ModelV2'])
const ENCODE_INDEX_CAMERA: Record<string, 'road' | 'wideRoad' | 'driver'> = {
  RoadEncodeIdx: 'road',
  QRoadEncodeIdx: 'road',
  WideRoadEncodeIdx: 'wideRoad',
  DriverEncodeIdx: 'driver',
}
const sortByTimeIfNeeded = <T extends { time: number }>(items: T[]) => {
  for (let i = 1; i < items.length; i++) {
    if (items[i].time < items[i - 1].time) {
      items.sort((a, b) => a.time - b.time)
      return
    }
  }
}
const polynomial = (coefficients: number[], time: number) => coefficients.reduceRight((sum, value) => sum * time + value, 0)
const compactModel = (path: any): OpenpilotModel | undefined => {
  const coefficients = [numbers(path?.XCoefficients), numbers(path?.YCoefficients), numbers(path?.ZCoefficients)]
  if (coefficients.some((value) => !value.length)) return undefined
  // The compact qlog path is a polynomial in model time, sampled at the
  // model's 33 quadratic time indices over its ten-second horizon.
  const [x, y, z] = coefficients.map((values) => Array.from({ length: 33 }, (_, index) => polynomial(values, 10 * (index / 32) ** 2)))
  return { position: { x, y, z }, laneLines: [], laneLineProbs: [], roadEdges: [], roadEdgeStds: [] }
}

// LogReader exposes the generated schema's capitalized field names. Keep only
// the values needed for playback, rather than retaining whole log messages.
export function createRouteLogCollector(summaryOnly = false, inspect = false, full = true) {
  const result: RouteLog = { source: full ? 'rlog' : 'qlog', gps: [], telemetry: [], frames: [], stateFrames: [], origins: {}, counts: {}, samples: {}, truncated: false }
  let inspectedBytes = 0
  if (inspect) result.messages = {}
  let current: Omit<RouteLogFrame, 'time' | 'model'> = {}
  let lastBasicFrame = -Infinity
  let lastFrame = -Infinity
  let lastSpeedTime = -Infinity
  let lastStateTime = -Infinity
  let lastTorqueTime = -Infinity
  let lastMonitoringTime = -Infinity
  const stateAt = (time: number) => ({
    ...current,
    speed: time - lastSpeedTime <= 0.5 ? current.speed : undefined,
    cruise: time - lastSpeedTime <= 0.5 ? current.cruise : undefined,
    monitoring: time - lastMonitoringTime <= 1 ? current.monitoring : undefined,
    steeringAngle: time - lastSpeedTime <= 0.5 ? current.steeringAngle : undefined,
    torque: time - lastTorqueTime <= 1 ? current.torque : undefined,
    enabled: time - lastStateTime <= 0.5 ? current.enabled : undefined,
    overriding: time - lastStateTime <= 0.5 ? current.overriding : undefined,
    alert: time - lastStateTime <= 0.5 ? current.alert : undefined,
    criticalWheel: time - lastStateTime <= 0.5 ? current.criticalWheel : undefined,
  })
  const indexed = new Set<string>()
  let hasFullModel = false
  let hasCounts = false

  const add = (event: any) => {
      let kind: string | undefined
      for (const key in event) {
        if (key !== 'LogMonoTime' && key !== 'Valid') {
          kind = key
          break
        }
      }
      if (!kind) return
      hasCounts = true
      result.counts[kind] = (result.counts[kind] ?? 0) + 1
      if (!summaryOnly && !SKIP_SAMPLE_KINDS.has(kind) && !(kind in result.samples)) {
        const value = JSON.stringify(event[kind])
        if (value?.length < 12000) result.samples[kind] = JSON.parse(value)
      }
      if (inspect && inspectedBytes < 2 * 1024 * 1024) {
        result.messages![kind] ??= []
        const samples = result.messages![kind]
        if (samples.length < 120) {
          const value = JSON.stringify(event[kind])
          if (value && value.length <= 16000) {
            samples.push({ time: seconds(event.LogMonoTime), value: JSON.parse(value) })
            inspectedBytes += value.length
          }
        }
      }
      if (event.Valid === false) return
      const timestamp = seconds(event.LogMonoTime)
      if (timestamp > 0) result.startTime ??= timestamp
      const gps = event.GpsLocationExternal ?? event.GpsLocation
      if (gps && (gps.HasFix === true || (gps.HasFix === undefined && gps.Flags & 1)) && timestamp > 0) {
        const { Latitude: latitude, Longitude: longitude, HorizontalAccuracy: accuracy } = gps
        if (Number.isFinite(latitude) && Number.isFinite(longitude) && Number.isFinite(accuracy) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && accuracy >= 0 && accuracy <= 100) {
          const previous = result.gps.at(-1)
          const point = { time: timestamp, latitude, longitude, accuracy }
          if (!previous || timestamp - previous.time >= 0.45) result.gps.push(point)
          else if (accuracy < previous.accuracy) result.gps[result.gps.length - 1] = point
        }
      }
      const params: any[] | undefined = event.InitData?.Params?.Entries
      if (Array.isArray(params) && params.length) {
        const value = (key: string) => params.find((entry) => entry?.Key === key)?.Value
        if (value('IsMetric') !== undefined) result.metric = String(value('IsMetric')) === '1'
        // openpilot logs every set parameter. A missing RecordFront is off.
        result.recordFront = String(value('RecordFront')) === '1'
      }
      if (event.InitData || event.DeviceState) {
        const type = (event.InitData ?? event.DeviceState).DeviceType
        if (current.calibration) current.calibration = { ...current.calibration, deviceType: type === 8 ? 'v0' : 'tici' }
        else current.calibration = { rpyCalib: [], wideFromDeviceEuler: [], deviceType: type === 8 ? 'v0' : 'tici' }
      }
      if (indexed.size < 3) {
        const camera = ENCODE_INDEX_CAMERA[kind]
        if (camera && !indexed.has(camera)) {
          const index = event[kind]
          if (index) {
            result.origins[camera] = seconds(index.TimestampEof) - Number(index.SegmentId ?? 0) / 20
            indexed.add(camera)
          }
        }
      }
      if (event.RoadCameraState) {
        current.roadSensor = sensor(event.RoadCameraState.Sensor)
        result.origins.road ??= seconds(event.RoadCameraState.TimestampEof)
      }
      if (event.WideRoadCameraState) {
        current.wideSensor = sensor(event.WideRoadCameraState.Sensor)
        result.origins.wideRoad ??= seconds(event.WideRoadCameraState.TimestampEof)
      }
      if (event.LiveCalibration) {
        const calibration = event.LiveCalibration
        current.calibration = { ...current.calibration, rpyCalib: calibration.CalStatus === 1 ? numbers(calibration.RpyCalib) : [], wideFromDeviceEuler: numbers(calibration.WideFromDeviceEuler), height: numbers(calibration.Height)[0] }
      }
      if (event.CarState && Number.isFinite(event.CarState.VEgo)) {
        current.speed = Math.max(0, event.CarState.VEgo * 3.6)
        const cruise = event.CarState.VCruiseCluster
        current.cruise = Number.isFinite(cruise) && cruise > 0 && cruise < 255 ? cruise : undefined
        current.steeringAngle = Number.isFinite(event.CarState.SteeringAngleDeg) ? event.CarState.SteeringAngleDeg : undefined
        lastSpeedTime = timestamp
      }
      if (event.DriverMonitoringState) {
        const monitoring = event.DriverMonitoringState
        const vision = monitoring.VisionPolicyState
        current.monitoring = {
          activePolicy: monitoring.ActivePolicy === 1 ? 'vision' : 'wheeltouch',
          isRHD: !!monitoring.IsRHD,
          alertLevel: ALERT_LEVELS[monitoring.AlertLevel],
          visionPolicyState: vision
            ? {
                faceDetected: !!vision.FaceDetected,
                isDistracted: !!vision.IsDistracted,
                awarenessPercent: vision.AwarenessPercent,
                pose: { pitch: vision.Pose?.Pitch, yaw: vision.Pose?.Yaw },
              }
            : undefined,
        }
        lastMonitoringTime = timestamp
      }
      if (event.CarOutput) {
        const torque = event.CarOutput.ActuatorsOutput?.Torque
        current.torque = Number.isFinite(torque) ? -torque : undefined
        lastTorqueTime = timestamp
      }
      if (event.SelfdriveState) {
        current = {
          ...current,
          enabled: !!event.SelfdriveState.Enabled,
          overriding: event.SelfdriveState.State === 4,
          alert: event.SelfdriveState.AlertSize > 0 ? alertText(event.SelfdriveState.AlertText1, event.SelfdriveState.AlertText2) : undefined,
          alertSeverity: event.SelfdriveState.AlertStatus === 2 ? 'critical' : 'warning',
          criticalWheel: event.SelfdriveState.AlertSize > 0 && event.SelfdriveState.AlertHudVisual === 2,
        }
        lastStateTime = timestamp
      }
      if ((event.CarState || event.SelfdriveState) && timestamp > 0) {
        const previous = result.telemetry.at(-1)
        const alertStatus = event.SelfdriveState?.AlertStatus ?? previous?.alertStatus
        if (!previous || timestamp - previous.time >= 0.45 || current.enabled !== previous.enabled || current.overriding !== previous.overriding || current.alert !== previous.alert) {
          result.telemetry.push({
            time: timestamp,
            speed: timestamp - lastSpeedTime <= 2.5 ? current.speed : undefined,
            enabled: timestamp - lastStateTime <= 2.5 ? current.enabled : undefined,
            overriding: current.overriding,
            alert: current.alert,
            alertStatus,
          })
        }
      }
      if (summaryOnly) return
      if ((event.CarState || event.SelfdriveState || event.CarOutput || event.DriverMonitoringState) && (timestamp - lastBasicFrame >= 0.045 || event.SelfdriveState || event.DriverMonitoringState)) {
        lastBasicFrame = timestamp
        const frame = { time: timestamp, ...stateAt(timestamp) }
        if (full) result.stateFrames!.push(frame)
        else result.frames.push(frame)
      }
      if (full && event.ModelV2) {
        hasFullModel = true
        const model = event.ModelV2
        const time = seconds(model.TimestampEof) || timestamp
        if (time - lastFrame < 0.045) return
        lastFrame = time
        const predictions = model.Meta?.DisengagePredictions
        const brake = numbers(predictions?.BrakeDisengageProbs)
        const steer = numbers(predictions?.SteerOverrideProbs)
        result.frames.push({
          time,
          ...stateAt(time),
          confidence: brake.length && steer.length ? (1 - Math.max(...brake)) * (1 - Math.max(...steer)) : undefined,
          model: { position: point(model.Position), laneLines: (model.LaneLines ?? []).map(point), laneLineProbs: numbers(model.LaneLineProbs), roadEdges: (model.RoadEdges ?? []).map(point), roadEdgeStds: numbers(model.RoadEdgeStds) },
        })
      } else if (full && event.DrivingModelData && !hasFullModel) {
        const model = compactModel(event.DrivingModelData.Path)
        if (model) result.frames.push({ time: timestamp, ...stateAt(timestamp), model, compact: true })
      }
  }

  const finish = (truncated = false): RouteLog => {
    result.truncated = truncated
    if (hasFullModel) result.frames = result.frames.filter((frame) => !frame.compact)
    sortByTimeIfNeeded(result.gps)
    sortByTimeIfNeeded(result.telemetry)
    sortByTimeIfNeeded(result.frames)
    if (hasFullModel) result.frames = smoothModels(result.frames)
    sortByTimeIfNeeded(result.stateFrames!)
    return result
  }

  const countKind = (kind: string) => {
    hasCounts = true
    result.counts[kind] = (result.counts[kind] ?? 0) + 1
  }

  const noteEvent = (kind: string, time: number, valid: boolean) => {
    countKind(kind)
    if (valid && time > 0) result.startTime ??= time
  }

  const needsKind = (kind: string): boolean => {
    // Wait until startTime is captured from the first valid timestamped event.
    if (result.startTime === undefined) return true
    if (SUMMARY_ONLY_KINDS.has(kind)) return true
    if (indexed.size < 3) {
      const camera = ENCODE_INDEX_CAMERA[kind]
      if (camera && !indexed.has(camera)) return true
    }
    if (summaryOnly) {
      if (kind === 'RoadCameraState' && result.origins.road === undefined) return true
      if (kind === 'WideRoadCameraState' && result.origins.wideRoad === undefined) return true
      return false
    }
    if (PLAYBACK_EXTRA_KINDS.has(kind)) return true
    if (full && FULL_ONLY_KINDS.has(kind)) return true
    if (!SKIP_SAMPLE_KINDS.has(kind) && !(kind in result.samples)) return true
    if (inspect && inspectedBytes < 2 * 1024 * 1024 && (result.messages![kind]?.length ?? 0) < 120) return true
    return false
  }

  return { add, countKind, noteEvent, needsKind, finish, hasEvents: () => hasCounts }
}

export async function inspectRouteLog(events: AsyncIterable<any>, signal?: AbortSignal, summaryOnly = false, inspect = false, full = true): Promise<RouteLog> {
  const collector = createRouteLogCollector(summaryOnly, inspect, full)
  let truncated = false
  try {
    for await (const event of events) {
      signal?.throwIfAborted()
      collector.add(event)
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (!collector.hasEvents()) throw error
    truncated = true
  }
  return collector.finish(truncated)
}

export function routeLogFrame(log: RouteLog, camera: 'road' | 'wideRoad' | 'driver', time: number) {
  const origin = log.origins[camera]
  if (origin === undefined) return undefined
  const target = origin + time
  const at = (frames: RouteLogFrame[]) => {
    let low = 0,
      high = frames.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      if (frames[middle].time <= target) low = middle + 1
      else high = middle - 1
    }
    const frame = frames[high]
    return frame && target - frame.time <= 0.5 ? frame : undefined
  }
  const frame = at(log.frames)
  const state = at(log.stateFrames ?? [])
  return state ? { ...frame, ...state, time: frame?.time ?? state.time } : frame
}
