import { forEachLogEvent, LogReader, toJSON } from './log-reader/index.ts'
import { Event, type XYZTData } from './log-reader/capnp/log.capnp.ts'

// Read high-frequency services directly with typed getters and project only
// services used by graphs, overlays, and CAN. First sample of each sampled kind
// still uses toJSON so route inspector samples stay complete.
const playbackEvents = new Set<number>([
  Event.INIT_DATA,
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

const wantedEvents = new Set<number>([...playbackEvents, Event.CAN, Event.CAR_PARAMS])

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

function createRouteEventProjector() {
  let first = true
  const sampled = new Set<number>()

  const shouldRead = (which: number) => first || wantedEvents.has(which)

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

  return { project, shouldRead }
}

export function routeLogEvents(stream: ReadableStream<Uint8Array>) {
  const { project, shouldRead } = createRouteEventProjector()
  return LogReader(stream, project, shouldRead)
}

export async function forEachRouteLogEvent(bytes: Uint8Array, onEvent: (event: any) => void) {
  const { project, shouldRead } = createRouteEventProjector()
  await forEachLogEvent(
    bytes,
    (event) => {
      const projected = project(event)
      if (projected !== undefined) onEvent(projected)
    },
    shouldRead,
  )
}
