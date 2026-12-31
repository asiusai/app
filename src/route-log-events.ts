import * as capnp from 'capnp-ts'
import { forEachLogMessage, LogReader, toJSON } from './log-reader/index.ts'
import { Event, type XYZTData } from './log-reader/capnp/log.capnp.ts'

// Read high-frequency services directly with typed getters and project only
// services used by graphs, overlays, and CAN. First sample of each sampled kind
// still uses toJSON so route inspector samples stay complete.
const playbackEvents = new Set<number>([
  Event.INIT_DATA,
  Event.CAR_PARAMS,
  Event.CAR_STATE,
  Event.CAR_OUTPUT,
  Event.DEVICE_STATE,
  Event.PERIPHERAL_STATE,
  Event.PANDA_STATES,
  Event.SELFDRIVE_STATE,
  Event.DRIVER_MONITORING_STATE,
  Event.RADAR_STATE,
  Event.MODEL_V2,
  Event.DRIVING_MODEL_DATA,
  Event.GPS_LOCATION,
  Event.GPS_LOCATION_EXTERNAL,
  Event.LIVE_CALIBRATION,
  Event.ROAD_CAMERA_STATE,
  Event.WIDE_ROAD_CAMERA_STATE,
  Event.ROAD_ENCODE_IDX,
  Event.Q_ROAD_ENCODE_IDX,
  Event.WIDE_ROAD_ENCODE_IDX,
  Event.DRIVER_ENCODE_IDX,
])

const wantedEvents = new Set<number>([...playbackEvents, Event.CAN])

const readU32LE = (buf: Uint8Array, off: number) => (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0

export type FastCanConsumer = (timeSec: number, valid: boolean, address: number, bus: number, buf: Uint8Array, datStart: number, datLen: number) => void

// Fast single-segment wire decoder for Event.CAN (CanData list). Falls back to
// capnp-ts for multi-segment messages or non-composite/far pointers.
function visitCanEventFast(buf: Uint8Array, onFrame: FastCanConsumer): { timeSec: number; valid: boolean } | null {
  if (buf.length < 16) return null
  if (readU32LE(buf, 0) !== 0) return null // multi-segment
  const seg0End = 8 + readU32LE(buf, 4) * 8
  if (seg0End > buf.length || seg0End < 16) return null

  const rootLo = readU32LE(buf, 8)
  const rootHi = readU32LE(buf, 12)
  if ((rootLo & 3) !== 0 || (rootLo === 0 && rootHi === 0)) return null
  const evData = 16 + (rootLo >> 2) * 8
  const evDataWords = rootHi & 0xffff
  const evPtrCount = rootHi >>> 16
  const evPtrStart = evData + evDataWords * 8
  if (evData < 8 || evPtrStart + evPtrCount * 8 > seg0End || evDataWords < 2) return null

  const which = buf[evData + 8] | (buf[evData + 9] << 8)
  if (which !== Event.CAN) return null
  const timeSec = (readU32LE(buf, evData) + readU32LE(buf, evData + 4) * 4294967296) / 1e9
  // Event.valid has default=true, so wire bit 0 at byte 10 is XORed with 1.
  const valid = (buf[evData + 10] & 1) === 0

  if (evPtrCount < 1) return { timeSec, valid }
  const lpLo = readU32LE(buf, evPtrStart)
  const lpHi = readU32LE(buf, evPtrStart + 4)
  if (lpLo === 0 && lpHi === 0) return { timeSec, valid }
  if ((lpLo & 3) !== 1 || (lpHi & 7) !== 7) return null

  const listStart = evPtrStart + 8 + (lpLo >> 2) * 8
  const totalWords = lpHi >>> 3
  if (listStart < 8 || listStart + 8 + totalWords * 8 > seg0End) return null

  const tagLo = readU32LE(buf, listStart)
  const tagHi = readU32LE(buf, listStart + 4)
  if ((tagLo & 3) !== 0) return null
  const elemCount = tagLo >>> 2
  const eDataWords = tagHi & 0xffff
  const ePtrCount = tagHi >>> 16
  const elemWords = eDataWords + ePtrCount
  if (elemCount * elemWords > totalWords) return null
  const eStride = elemWords * 8
  const eDataBytes = eDataWords * 8

  // Validate all element pointers before emitting so fallback stays exact on malformed wires.
  let elemOff = listStart + 8
  for (let i = 0; i < elemCount; i++, elemOff += eStride) {
    if (ePtrCount >= 1) {
      const dpOff = elemOff + eDataBytes
      const dpLo = readU32LE(buf, dpOff)
      const dpHi = readU32LE(buf, dpOff + 4)
      if (dpLo !== 0 || dpHi !== 0) {
        if ((dpLo & 3) !== 1 || (dpHi & 7) !== 2) return null
        const datLen = dpHi >>> 3
        const datStart = dpOff + 8 + (dpLo >> 2) * 8
        if (datStart < 8 || datStart + datLen > seg0End) return null
      }
    }
  }

  elemOff = listStart + 8
  for (let i = 0; i < elemCount; i++, elemOff += eStride) {
    const address = eDataWords >= 1 ? readU32LE(buf, elemOff) : 0
    const src = eDataWords >= 1 ? buf[elemOff + 6] : 0
    let datStart = 0
    let datLen = 0
    if (ePtrCount >= 1) {
      const dpOff = elemOff + eDataBytes
      const dpLo = readU32LE(buf, dpOff)
      const dpHi = readU32LE(buf, dpOff + 4)
      if (dpLo !== 0 || dpHi !== 0) {
        datLen = dpHi >>> 3
        datStart = dpOff + 8 + (dpLo >> 2) * 8
      }
    }
    onFrame(timeSec, valid, address, src, buf, datStart, datLen)
  }
  return { timeSec, valid }
}

const readU64 = (value: { toDataView(): DataView }) => value.toDataView().getBigUint64(0, true)

const readNumberList = (list: { getLength(): number; get(i: number): number }): number[] => {
  const len = list.getLength()
  const out = new Array<number>(len)
  for (let i = 0; i < len; i++) out[i] = list.get(i)
  return out
}

const readXYZ = (data: XYZTData) => ({
  X: data.hasX() ? readNumberList(data.getX()) : [],
  Y: data.hasY() ? readNumberList(data.getY()) : [],
  Z: data.hasZ() ? readNumberList(data.getZ()) : [],
})

const readXT = (data: XYZTData) => ({
  X: data.hasX() ? readNumberList(data.getX()) : [],
  T: data.hasT() ? readNumberList(data.getT()) : [],
})

function createRouteEventProjector(includeCan = true) {
  let first = true
  const sampled = new Set<number>()

  const shouldRead = (which: number) => first || (includeCan ? wantedEvents.has(which) : playbackEvents.has(which))

  const noteFirst = (valid: boolean) => {
    if (first && valid) first = false
  }

  const project = (event: Event) => {
      const which = event.which()
      if (which === Event.CAN) {
        const valid = event.getValid()
        if (valid) first = false
        const list = event.getCan()
        const len = list.getLength()
        const frames = new Array<{ Address: number; Src: number; Dat: Uint8Array }>(len)
        for (let i = 0; i < len; i++) {
          const frame = list.get(i)
          frames[i] = { Address: frame.getAddress(), Src: frame.getSrc(), Dat: frame.getDat().toUint8Array() }
        }
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          Can: frames,
        }
      }
      if (which === Event.CAR_PARAMS) {
        const valid = event.getValid()
        if (valid) first = false
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          CarParams: { CarFingerprint: event.getCarParams().getCarFingerprint() },
        }
      }

      const include = first || playbackEvents.has(which)
      if (!include) return undefined

      const valid = event.getValid()
      if (first && valid) first = false

      // SKIP_SAMPLE_KINDS in route-log.ts never store samples for these, so direct extraction is always exact.
      if (which === Event.ROAD_CAMERA_STATE) {
        const cam = event.getRoadCameraState()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          RoadCameraState: { Sensor: cam.getSensor(), TimestampEof: readU64(cam.getTimestampEof()) },
        }
      }
      if (which === Event.WIDE_ROAD_CAMERA_STATE) {
        const cam = event.getWideRoadCameraState()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          WideRoadCameraState: { Sensor: cam.getSensor(), TimestampEof: readU64(cam.getTimestampEof()) },
        }
      }
      if (which === Event.MODEL_V2) {
        const m = event.getModelV2()
        const action = m.hasAction() ? m.getAction() : undefined
        const lanes = m.hasLaneLines() ? m.getLaneLines() : undefined
        const laneLen = lanes ? lanes.getLength() : 0
        const laneLines = new Array(laneLen)
        for (let i = 0; i < laneLen; i++) laneLines[i] = readXYZ(lanes!.get(i))
        const edges = m.hasRoadEdges() ? m.getRoadEdges() : undefined
        const edgeLen = edges ? edges.getLength() : 0
        const roadEdges = new Array(edgeLen)
        for (let i = 0; i < edgeLen; i++) roadEdges[i] = readXYZ(edges!.get(i))
        const leads = m.hasLeadsV3() ? m.getLeadsV3() : undefined
        const lead0 = leads && leads.getLength() > 0 ? leads.get(0) : undefined
        const meta = m.hasMeta() ? m.getMeta() : undefined
        const disengage = meta?.hasDisengagePredictions() ? meta.getDisengagePredictions() : undefined
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          ModelV2: {
            TimestampEof: readU64(m.getTimestampEof()),
            ModelExecutionTime: m.getModelExecutionTime(),
            FrameDropPerc: m.getFrameDropPerc(),
            Action: action
              ? {
                  DesiredAcceleration: action.getDesiredAcceleration(),
                  DesiredCurvature: action.getDesiredCurvature(),
                  ShouldStop: action.getShouldStop(),
                }
              : undefined,
            Position: m.hasPosition() ? readXYZ(m.getPosition()) : undefined,
            Velocity: m.hasVelocity() ? readXT(m.getVelocity()) : undefined,
            Acceleration: m.hasAcceleration() ? readXT(m.getAcceleration()) : undefined,
            LaneLines: laneLines,
            LaneLineProbs: m.hasLaneLineProbs() ? readNumberList(m.getLaneLineProbs()) : [],
            RoadEdges: roadEdges,
            RoadEdgeStds: m.hasRoadEdgeStds() ? readNumberList(m.getRoadEdgeStds()) : [],
            LeadsV3: lead0
              ? [
                  {
                    Prob: lead0.getProb(),
                    X: lead0.hasX() ? readNumberList(lead0.getX()) : [],
                    V: lead0.hasV() ? readNumberList(lead0.getV()) : [],
                  },
                ]
              : [],
            Meta: meta
              ? {
                  HardBrakePredicted: meta.getHardBrakePredicted(),
                  DesireState: meta.hasDesireState() ? readNumberList(meta.getDesireState()) : [],
                  DisengagePredictions: disengage
                    ? {
                        T: disengage.hasT() ? readNumberList(disengage.getT()) : [],
                        BrakeDisengageProbs: disengage.hasBrakeDisengageProbs() ? readNumberList(disengage.getBrakeDisengageProbs()) : [],
                        GasDisengageProbs: disengage.hasGasDisengageProbs() ? readNumberList(disengage.getGasDisengageProbs()) : [],
                        SteerOverrideProbs: disengage.hasSteerOverrideProbs() ? readNumberList(disengage.getSteerOverrideProbs()) : [],
                      }
                    : undefined,
                }
              : undefined,
          },
        }
      }

      // Keep the first occurrence of each remaining service as full toJSON so route-log samples match verbatim.
      if (!sampled.has(which)) {
        sampled.add(which)
        return toJSON(event)
      }

      if (which === Event.CAR_STATE) {
        const cs = event.getCarState()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          CarState: {
            CanErrorCounter: cs.getCanErrorCounter(),
            CanValid: cs.getCanValid(),
            CanTimeout: cs.getCanTimeout(),
            VEgo: cs.getVEgo(),
            VCruiseCluster: cs.getVCruiseCluster(),
            AEgo: cs.getAEgo(),
            GasPressed: cs.getGasPressed(),
            BrakePressed: cs.getBrakePressed(),
            SteeringAngleDeg: cs.getSteeringAngleDeg(),
            SteeringPressed: cs.getSteeringPressed(),
            LeftBlinker: cs.getLeftBlinker(),
            RightBlinker: cs.getRightBlinker(),
            GearShifter: cs.getGearShifter(),
          },
        }
      }
      if (which === Event.CAR_OUTPUT) {
        const co = event.getCarOutput()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          CarOutput: {
            ActuatorsOutput: co.hasActuatorsOutput() ? { Torque: co.getActuatorsOutput().getTorque() } : undefined,
          },
        }
      }
      if (which === Event.SELFDRIVE_STATE) {
        const sd = event.getSelfdriveState()
        const alertSize = sd.getAlertSize()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          SelfdriveState: {
            Enabled: sd.getEnabled(),
            State: sd.getState(),
            AlertSize: alertSize,
            AlertText1: alertSize > 0 ? sd.getAlertText1() : '',
            AlertText2: alertSize > 0 ? sd.getAlertText2() : '',
            AlertStatus: sd.getAlertStatus(),
            AlertHudVisual: sd.getAlertHudVisual(),
          },
        }
      }
      if (which === Event.ROAD_ENCODE_IDX) {
        const idx = event.getRoadEncodeIdx()
        return { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, RoadEncodeIdx: { TimestampEof: readU64(idx.getTimestampEof()), SegmentId: idx.getSegmentId() } }
      }
      if (which === Event.Q_ROAD_ENCODE_IDX) {
        const idx = event.getQRoadEncodeIdx()
        return { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, QRoadEncodeIdx: { TimestampEof: readU64(idx.getTimestampEof()), SegmentId: idx.getSegmentId() } }
      }
      if (which === Event.WIDE_ROAD_ENCODE_IDX) {
        const idx = event.getWideRoadEncodeIdx()
        return { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, WideRoadEncodeIdx: { TimestampEof: readU64(idx.getTimestampEof()), SegmentId: idx.getSegmentId() } }
      }
      if (which === Event.DRIVER_ENCODE_IDX) {
        const idx = event.getDriverEncodeIdx()
        return { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, DriverEncodeIdx: { TimestampEof: readU64(idx.getTimestampEof()), SegmentId: idx.getSegmentId() } }
      }
      if (which === Event.RADAR_STATE) {
        const rs = event.getRadarState()
        const lead = rs.hasLeadOne() ? rs.getLeadOne() : undefined
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          RadarState: { LeadOne: lead ? { Status: lead.getStatus(), DRel: lead.getDRel() } : undefined },
        }
      }
      if (which === Event.DRIVER_MONITORING_STATE) {
        const dm = event.getDriverMonitoringState()
        const vision = dm.getVisionPolicyState()
        const pose = vision.getPose()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          DriverMonitoringState: {
            ActivePolicy: dm.getActivePolicy(),
            IsRHD: dm.getIsRHD(),
            AlertLevel: dm.getAlertLevel(),
            VisionPolicyState: {
              FaceDetected: vision.getFaceDetected(),
              IsDistracted: vision.getIsDistracted(),
              AwarenessPercent: vision.getAwarenessPercent(),
              Pose: { Pitch: pose.getPitch(), Yaw: pose.getYaw() },
            },
          },
        }
      }
      if (which === Event.DEVICE_STATE) {
        const ds = event.getDeviceState()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          DeviceState: {
            DeviceType: ds.getDeviceType(),
            CpuTempC: ds.hasCpuTempC() ? readNumberList(ds.getCpuTempC()) : [],
            GpuTempC: ds.hasGpuTempC() ? readNumberList(ds.getGpuTempC()) : [],
            CpuUsagePercent: ds.hasCpuUsagePercent() ? readNumberList(ds.getCpuUsagePercent()) : [],
            GpuUsagePercent: ds.getGpuUsagePercent(),
            FanSpeedPercentDesired: ds.getFanSpeedPercentDesired(),
          },
        }
      }
      if (which === Event.PERIPHERAL_STATE) {
        const ps = event.getPeripheralState()
        return {
          LogMonoTime: readU64(event.getLogMonoTime()),
          Valid: valid,
          PeripheralState: { Voltage: ps.getVoltage(), FanSpeedRpm: ps.getFanSpeedRpm() },
        }
      }
      if (which === Event.GPS_LOCATION || which === Event.GPS_LOCATION_EXTERNAL) {
        const gps = which === Event.GPS_LOCATION ? event.getGpsLocation() : event.getGpsLocationExternal()
        const payload = {
          HasFix: gps.getHasFix(),
          Flags: gps.getFlags(),
          Latitude: gps.getLatitude(),
          Longitude: gps.getLongitude(),
          HorizontalAccuracy: gps.getHorizontalAccuracy(),
        }
        return which === Event.GPS_LOCATION
          ? { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, GpsLocation: payload }
          : { LogMonoTime: readU64(event.getLogMonoTime()), Valid: valid, GpsLocationExternal: payload }
      }

      return toJSON(event)
  }

  return { project, shouldRead, noteFirst }
}

export function routeLogEvents(stream: ReadableStream<Uint8Array>, includeCan = true) {
  const { project, shouldRead } = createRouteEventProjector(includeCan)
  return LogReader(stream, project, shouldRead)
}

export async function forEachRouteLogEvent(
  bytes: Uint8Array,
  onEvent: (event: any) => void,
  includeCan = true,
  onSkip?: (which: number) => void,
  onFastCanFrame?: FastCanConsumer,
  onFastCanEvent?: (timeSec: number, valid: boolean) => void,
) {
  const { project, shouldRead, noteFirst } = createRouteEventProjector(includeCan)
  await forEachLogMessage(
    bytes,
    (msgBytes, which) => {
      if (which === Event.CAN && onFastCanFrame) {
        const fast = visitCanEventFast(msgBytes, onFastCanFrame)
        if (fast) {
          noteFirst(fast.valid)
          onFastCanEvent?.(fast.timeSec, fast.valid)
          return
        }
      }
      const message = new capnp.Message(msgBytes, false)
      const projected = project(message.getRoot(Event))
      if (projected !== undefined) onEvent(projected)
    },
    shouldRead,
    onSkip,
  )
}
