export type SignalPoint = [time: number, value: number | null]
export type SignalDefinition = { id: string; group: string; label: string; unit: string; color: string; states?: string[]; range?: [number, number]; precision?: number; rlogOnly?: boolean }
const flag = ['Off', 'On']
export const routeSignals: SignalDefinition[] = [
  { id: 'speed', group: 'Speed', label: 'Speed', unit: 'km/h', color: '#60a5fa' },
  { id: 'cruise', group: 'Speed', label: 'Cruise speed', unit: 'km/h', color: '#a78bfa' },
  { id: 'acceleration', group: 'Acceleration', label: 'Acceleration', unit: 'm/s²', color: '#38bdf8' },
  { id: 'voltage', group: 'Voltage', label: 'Supply voltage', unit: 'V', color: '#fbbf24' },
  { id: 'cpuTemperature', group: 'Temperature', label: 'CPU temperature', unit: '°C', color: '#fb923c' },
  { id: 'gpuTemperature', group: 'Temperature', label: 'GPU temperature', unit: '°C', color: '#f472b6' },
  { id: 'cpuLoad', group: 'CPU', label: 'CPU load', unit: '%', color: '#c084fc', range: [0, 100] },
  { id: 'gpuLoad', group: 'GPU', label: 'GPU load', unit: '%', color: '#22d3ee', range: [0, 100] },
  { id: 'fanSpeed', group: 'Fan', label: 'Fan speed', unit: 'RPM', color: '#2dd4bf' },
  { id: 'fanTarget', group: 'Fan', label: 'Fan command', unit: '%', color: '#fbbf24', range: [0, 100] },
  { id: 'canErrors', group: 'CAN faults', label: 'CAN error counter', unit: '', color: '#f87171' },
  { id: 'canFault', group: 'CAN faults', label: 'CAN fault', unit: '', color: '#fb7185', states: ['Healthy', 'Fault'] },
  { id: 'accelerator', group: 'Accelerator', label: 'Accelerator pressed', unit: '', color: '#34d399', states: flag },
  { id: 'brake', group: 'Brake', label: 'Brake pressed', unit: '', color: '#f87171', states: flag },
  { id: 'steering', group: 'Steering', label: 'Steering angle', unit: '°', color: '#a78bfa' },
  { id: 'steeringOverride', group: 'Steering', label: 'Driver steering input', unit: '', color: '#e879f9', states: flag },
  { id: 'leftIndicator', group: 'Indicators', label: 'Left indicator', unit: '', color: '#4ade80', states: flag },
  { id: 'rightIndicator', group: 'Indicators', label: 'Right indicator', unit: '', color: '#2dd4bf', states: flag },
  { id: 'gear', group: 'Gears', label: 'Gear', unit: '', color: '#fbbf24', states: ['Unknown', 'Park', 'Drive', 'Neutral', 'Reverse', 'Sport', 'Low', 'Brake', 'Eco', 'Manual'] },
  { id: 'focus', group: 'Driver focus', label: 'Driver focus', unit: '', color: '#2dd4bf', states: ['No face detected', 'Distracted', 'Attentive'] },
  { id: 'engaged', group: 'Engagement', label: 'Engaged', unit: '', color: '#34d399', states: flag },
  { id: 'leadDistance', group: 'Following distance', label: 'Lead distance', unit: 'm', color: '#38bdf8' },
  { id: 'modelAcceleration', group: 'Model action', label: 'Desired acceleration', unit: 'm/s²', color: '#38bdf8' },
  { id: 'modelCurvature', group: 'Model action', label: 'Desired curvature', unit: '1/km', color: '#a78bfa', precision: 2 },
  { id: 'modelStop', group: 'Model action', label: 'Model stop request', unit: '', color: '#f87171', states: flag },
  { id: 'laneLeft', group: 'Lane confidence', label: 'Left lane probability', unit: '%', color: '#34d399', range: [0, 100] },
  { id: 'laneRight', group: 'Lane confidence', label: 'Right lane probability', unit: '%', color: '#2dd4bf', range: [0, 100] },
  { id: 'modelSpeed1s', group: 'Model motion', label: 'Model speed (+1 s)', unit: 'km/h', color: '#60a5fa', rlogOnly: true },
  { id: 'modelAcceleration1s', group: 'Model motion', label: 'Model acceleration (+1 s)', unit: 'm/s²', color: '#38bdf8', rlogOnly: true },
  { id: 'edgeLeft', group: 'Road edges', label: 'Left road edge uncertainty', unit: 'm', color: '#fb923c', precision: 2, rlogOnly: true },
  { id: 'edgeRight', group: 'Road edges', label: 'Right road edge uncertainty', unit: 'm', color: '#f472b6', precision: 2, rlogOnly: true },
  { id: 'modelLeadProbability', group: 'Model lead', label: 'Model lead probability', unit: '%', color: '#fbbf24', range: [0, 100], rlogOnly: true },
  { id: 'modelLeadDistance', group: 'Model lead', label: 'Model lead distance', unit: 'm', color: '#38bdf8', rlogOnly: true },
  { id: 'modelLeadSpeed', group: 'Model lead', label: 'Model lead speed', unit: 'km/h', color: '#a78bfa', rlogOnly: true },
  { id: 'modelBrake2s', group: 'Disengagement prediction', label: 'Brake disengagement (+2 s)', unit: '%', color: '#f87171', range: [0, 100], rlogOnly: true },
  { id: 'modelGas2s', group: 'Disengagement prediction', label: 'Accelerator disengagement (+2 s)', unit: '%', color: '#fbbf24', range: [0, 100], rlogOnly: true },
  { id: 'modelSteer2s', group: 'Disengagement prediction', label: 'Steering override (+2 s)', unit: '%', color: '#c084fc', range: [0, 100], rlogOnly: true },
  { id: 'modelHardBrake', group: 'Disengagement prediction', label: 'Hard braking predicted', unit: '', color: '#fb7185', states: flag, rlogOnly: true },
  { id: 'modelLaneChangeLeft', group: 'Lane change prediction', label: 'Left lane change probability', unit: '%', color: '#4ade80', range: [0, 100], rlogOnly: true },
  { id: 'modelLaneChangeRight', group: 'Lane change prediction', label: 'Right lane change probability', unit: '%', color: '#2dd4bf', range: [0, 100], rlogOnly: true },
  { id: 'modelRuntime', group: 'Model performance', label: 'Model execution time', unit: 'ms', color: '#fb923c', precision: 1 },
  { id: 'modelFrameDrops', group: 'Model performance', label: 'Model frame drops', unit: '%', color: '#f87171', range: [0, 100] },
]
export type RouteInsights = {
  segment: number
  series: Record<string, SignalPoint[]>
  truncated: boolean
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const boolean = (value: unknown) => (typeof value === 'boolean' ? Number(value) : undefined)
const max = (value: unknown) => {
  if (!Array.isArray(value)) return undefined
  let best = -Infinity
  for (let i = 0; i < value.length; i++) {
    const v = value[i]
    if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v > best) best = v
  }
  return best === -Infinity ? undefined : best
}
const average = (value: unknown) => {
  if (!Array.isArray(value)) return undefined
  let sum = 0
  let count = 0
  for (let i = 0; i < value.length; i++) {
    const v = value[i]
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v
      count++
    }
  }
  return count ? sum / count : undefined
}
const seconds = (value: unknown) => Number(value) / 1e9
const probability = (value: unknown) => (finite(value) && value >= 0 && value <= 1 ? value * 100 : undefined)
const scale = (value: unknown, factor: number) => (finite(value) ? value * factor : undefined)
const nonnegative = (value: unknown) => (finite(value) && value >= 0 ? value : undefined)
// Read the stated prediction horizon. Do not extrapolate missing predictions.
function horizon(values: unknown, times: unknown, target: number): number | undefined {
  if (!Array.isArray(values) || !Array.isArray(times)) return
  const right = times.findIndex((time) => finite(time) && time >= target)
  if (right < 0 || !finite(values[right])) return
  if (times[right] === target) return values[right]
  if (!right || !finite(times[right - 1]) || !finite(values[right - 1]) || times[right - 1] >= times[right]) return
  return values[right - 1] + ((values[right] - values[right - 1]) * (target - times[right - 1])) / (times[right] - times[right - 1])
}

// Retain extrema and transitions while bounding the data kept for long drives.
export function compactSignal(points: SignalPoint[], bucketSeconds = 0.5): SignalPoint[] {
  const output: SignalPoint[] = []
  let bFirst: SignalPoint | null = null
  let bMin: SignalPoint | null = null
  let bMax: SignalPoint | null = null
  let bLast: SignalPoint | null = null
  let bIndex = NaN
  const flush = () => {
    if (!bFirst) return
    const start = output.length
    output.push(bFirst)
    let midA = bMin!
    let midB = bMax!
    if (midA[0] > midB[0]) {
      midA = bMax!
      midB = bMin!
    }
    if (midA !== bFirst && midA !== bLast) output.push(midA)
    if (midB !== bFirst && midB !== midA && midB !== bLast) output.push(midB)
    if (bLast !== bFirst) output.push(bLast!)
    // Preserve time ordering if caller passed unsorted points within a bucket.
    const count = output.length - start
    if (count > 1) {
      let unsorted = false
      for (let i = start + 1; i < output.length; i++) {
        if (output[i][0] < output[i - 1][0]) {
          unsorted = true
          break
        }
      }
      if (unsorted) {
        const slice = output.slice(start).sort((a, b) => a[0] - b[0])
        for (let i = 0; i < count; i++) output[start + i] = slice[i]
      }
    }
    bFirst = bMin = bMax = bLast = null
    bIndex = NaN
  }
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    const v = point[1]
    if (v === null) {
      flush()
      if (output.length === 0 || output[output.length - 1][1] !== null) output.push(point)
    } else {
      const idx = Math.floor(point[0] / bucketSeconds)
      if (bFirst !== null && idx !== bIndex) flush()
      if (bFirst === null) {
        bFirst = bMin = bMax = bLast = point
        bIndex = idx
      } else {
        if (v < bMin![1]!) bMin = point
        if (v > bMax![1]!) bMax = point
        bLast = point
      }
    }
  }
  flush()
  return output
}

export function createRouteInsights(segment: number, clipOffset = 0, full = true) {
  const result: RouteInsights = { segment, series: {}, truncated: false }
  let first: number | undefined
  let origin: number | undefined
  let peripheralVoltage = false
  let hasFullModel = false
  const put = (id: string, time: number, value: unknown) => {
    result.series[id] ??= []
    const points = result.series[id]
    if (points.length >= 30000) throw new Error('This log segment exceeds the graph memory limit.')
    points.push([time, finite(value) ? value : null])
  }
  const add = (event: any) => {
    const time = seconds(event.LogMonoTime)
    if (!finite(time) || time < 0) return
    first ??= time
    if (origin === undefined) {
      const index = event.RoadEncodeIdx ?? event.QRoadEncodeIdx ?? event.NarrowRoadEncodeIdx ?? event.QNarrowRoadEncodeIdx
      if (index) {
        const candidate = seconds(index.TimestampEof) - Number(index.SegmentId ?? 0) / 20
        if (finite(candidate) && candidate > 0) origin = candidate
      }
    }
    if (event.Can) return
    const valid = event.Valid !== false
    if (event.CarState) {
      const car = event.CarState
      put('canErrors', time, valid ? car.CanErrorCounter : null)
      put('canFault', time, !valid ? null : car.CanValid === false || car.CanTimeout === true ? 1 : typeof car.CanValid === 'boolean' ? 0 : null)
      const ok = valid && car.CanValid !== false
      put('speed', time, ok && finite(car.VEgo) && car.VEgo >= 0 ? car.VEgo * 3.6 : null)
      put('cruise', time, ok && finite(car.VCruiseCluster) && car.VCruiseCluster > 0 && car.VCruiseCluster < 255 ? car.VCruiseCluster : null)
      put('acceleration', time, ok ? car.AEgo : null)
      put('accelerator', time, ok ? boolean(car.GasPressed) : null)
      put('brake', time, ok ? boolean(car.BrakePressed) : null)
      put('steering', time, ok ? car.SteeringAngleDeg : null)
      put('steeringOverride', time, ok ? boolean(car.SteeringPressed) : null)
      put('leftIndicator', time, ok ? boolean(car.LeftBlinker) : null)
      put('rightIndicator', time, ok ? boolean(car.RightBlinker) : null)
      put('gear', time, ok && car.GearShifter > 0 && car.GearShifter < 10 ? car.GearShifter : null)
    }
    if (event.DeviceState) {
      const device = event.DeviceState
      put('cpuTemperature', time, valid ? max(device.CpuTempC) : null)
      put('gpuTemperature', time, valid ? max(device.GpuTempC) : null)
      put('cpuLoad', time, valid ? average(device.CpuUsagePercent) : null)
      put('gpuLoad', time, valid && device.GpuUsagePercent >= 0 && device.GpuUsagePercent <= 100 ? device.GpuUsagePercent : null)
      put('fanTarget', time, valid && finite(device.FanSpeedPercentDesired) && device.FanSpeedPercentDesired >= 0 && device.FanSpeedPercentDesired <= 100 ? device.FanSpeedPercentDesired : null)
    }
    if (event.PeripheralState) {
      const voltage = event.PeripheralState.Voltage
      if (valid && finite(voltage) && voltage > 0) peripheralVoltage = true
      put('voltage', time, valid && voltage > 0 ? voltage / 1000 : null)
      put('fanSpeed', time, valid ? nonnegative(event.PeripheralState.FanSpeedRpm) : null)
    }
    if (event.PandaStates && !peripheralVoltage) {
      const voltage = event.PandaStates.find((panda: any) => finite(panda.Voltage) && panda.Voltage > 0)?.Voltage
      put('voltage', time, valid && voltage > 0 ? voltage / 1000 : null)
    }
    if (event.SelfdriveState) put('engaged', time, valid ? boolean(event.SelfdriveState.Enabled) : null)
    if (event.DriverMonitoringState) {
      const state = event.DriverMonitoringState
      const vision = state.VisionPolicyState
      const focus = state.ActivePolicy === 1 && vision && typeof vision.FaceDetected === 'boolean' ? (!vision.FaceDetected ? 0 : typeof vision.IsDistracted === 'boolean' ? (vision.IsDistracted ? 1 : 2) : null) : null
      put('focus', time, valid ? focus : null)
    }
    if (event.RadarState) {
      const lead = event.RadarState.LeadOne
      put('leadDistance', time, valid && (lead?.Present === true || lead?.Status === true) && lead.DRel >= 0 ? lead.DRel : null)
    }
    const model = full ? event.ModelV2 : undefined
    if (model) hasFullModel = true
    const compact = !hasFullModel ? event.DrivingModelData : undefined
    const prediction = model ?? compact
    if (prediction) {
      const captureTime = seconds(model?.TimestampEof)
      const modelTime = finite(captureTime) && captureTime > 0 ? captureTime : time
      const putModel = (id: string, value: unknown) => put(id, modelTime, valid ? value : null)
      putModel('modelAcceleration', prediction.Action?.DesiredAcceleration)
      putModel('modelCurvature', scale(prediction.Action?.DesiredCurvature, 1000))
      putModel('modelStop', boolean(prediction.Action?.ShouldStop))
      putModel('laneLeft', probability(model ? model.LaneLineProbs?.[1] : compact.LaneLineMeta?.LeftProb))
      putModel('laneRight', probability(model ? model.LaneLineProbs?.[2] : compact.LaneLineMeta?.RightProb))
      putModel('modelRuntime', scale(nonnegative(prediction.ModelExecutionTime), 1000))
      putModel('modelFrameDrops', prediction.FrameDropPerc)
      if (model) {
        putModel('modelSpeed1s', scale(horizon(model.Velocity?.X, model.Velocity?.T, 1), 3.6))
        putModel('modelAcceleration1s', horizon(model.Acceleration?.X, model.Acceleration?.T, 1))
        putModel('edgeLeft', nonnegative(model.RoadEdgeStds?.[0]))
        putModel('edgeRight', nonnegative(model.RoadEdgeStds?.[1]))
        const lead = model.LeadsV3?.[0]
        const leadDetected = (probability(lead?.Prob) ?? 0) > 50
        putModel('modelLeadProbability', probability(lead?.Prob))
        putModel('modelLeadDistance', leadDetected ? nonnegative(lead.X?.[0]) : null)
        putModel('modelLeadSpeed', leadDetected ? scale(nonnegative(lead.V?.[0]), 3.6) : null)
        const disengage = model.Meta?.DisengagePredictions
        putModel('modelBrake2s', probability(horizon(disengage?.BrakeDisengageProbs, disengage?.T, 2)))
        putModel('modelGas2s', probability(horizon(disengage?.GasDisengageProbs, disengage?.T, 2)))
        putModel('modelSteer2s', probability(horizon(disengage?.SteerOverrideProbs, disengage?.T, 2)))
        putModel('modelHardBrake', boolean(model.Meta?.HardBrakePredicted))
        putModel('modelLaneChangeLeft', probability(model.Meta?.DesireState?.[3]))
        putModel('modelLaneChangeRight', probability(model.Meta?.DesireState?.[4]))
      }
    }
  }
  const finish = (truncated = false): RouteInsights => {
    result.truncated = truncated
    const offset = (origin ?? first ?? 0) + clipOffset - segment * 60
    const startSec = segment * 60
    const endSec = (segment + 1) * 60
    for (const [id, points] of Object.entries(result.series)) {
      const aligned: SignalPoint[] = []
      let sorted = true
      let prevTime = -Infinity
      for (let i = 0; i < points.length; i++) {
        const pt = points[i]
        const t = pt[0] - offset
        if (t >= startSec && t < endSec) {
          if (t < prevTime) sorted = false
          prevTime = t
          aligned.push([t, pt[1]])
        }
      }
      if (!sorted) aligned.sort((a, b) => a[0] - b[0])
      result.series[id] = compactSignal(aligned)
    }
    return result
  }
  const noteTime = (time: number) => {
    if (finite(time) && time >= 0) first ??= time
  }
  return { add, noteTime, finish }
}

export async function readRouteInsights(events: AsyncIterable<any>, segment: number, clipOffset = 0): Promise<RouteInsights> {
  const collector = createRouteInsights(segment, clipOffset)
  try {
    for await (const event of events) collector.add(event)
  } catch (error) {
    if (error instanceof Error && /memory limit/.test(error.message)) throw error
    const result = collector.finish(true)
    if (!Object.values(result.series).some((points) => points.some((point) => point[1] !== null))) throw error
    return result
  }
  return collector.finish()
}

export function signalAt(points: SignalPoint[], time: number): number | undefined {
  let low = 0,
    high = points.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (points[mid][0] <= time) low = mid + 1
    else high = mid
  }
  const point = points[low - 1]
  return point && time - point[0] <= 2.5 && point[1] !== null ? point[1] : undefined
}
