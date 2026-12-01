import { LogReader, toJSON } from './log-reader/index.ts'
import { Event } from './log-reader/capnp/log.capnp.ts'

// Read CAN payloads directly and project only services used by graphs and overlays.
// All three views share this event stream. The file inspector reads every service.
const playbackEvents = new Set([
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

export function routeLogEvents(stream: ReadableStream<Uint8Array>) {
  let first = true
  return LogReader(stream, (event) => {
    if (event.isCan() || event.isCarParams()) {
      if (event.getValid()) first = false
      return {
        LogMonoTime: event.getLogMonoTime().toDataView().getBigUint64(0, true),
        Valid: event.getValid(),
        ...(event.isCan() ? { Can: event.getCan().map((frame) => ({ Address: frame.getAddress(), Src: frame.getSrc(), Dat: frame.getDat().toUint8Array() })) } : { CarParams: { CarFingerprint: event.getCarParams().getCarFingerprint() } }),
      }
    }
    // Retain the initial timestamp, including when the segment has no video.
    const include = first || playbackEvents.has(event.which())
    if (event.getValid()) first = false
    return include ? toJSON(event) : undefined
  })
}
