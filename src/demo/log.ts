import { parseRouteLog, parseRouteLogData } from '../route-log-client.ts'
import type { RouteCanLog } from '../route-can-data.ts'
import type { RouteLog } from '../route-log.ts'
import { RouteFileCache } from '../route-file-cache.ts'
import { fetchDemoAsset } from './asset.ts'
import { demoFileUrl } from './recording.ts'

// The device's live state replays the demo drive's full log.
const RLOG = demoFileUrl('0/rlog.zst')
const rawLogs = new RouteFileCache(
  async (_file, signal) => {
    const response = await fetchDemoAsset(RLOG, { signal })
    return new Uint8Array(await response.arrayBuffer())
  },
  (bytes) => bytes.byteLength,
  64 * 1024 * 1024,
)

export const readDemoLog = (signal: AbortSignal) => rawLogs.load({ path: RLOG, name: 'rlog.zst', segment: 0, size: 0 }, signal)

let cached: RouteLog | undefined
let cachedCan: RouteCanLog | undefined

export async function loadDemoCan(signal: AbortSignal): Promise<RouteCanLog> {
  signal.throwIfAborted()
  if (cachedCan) return cachedCan
  const result = await parseRouteLogData(await readDemoLog(signal), signal, 0, true)
  if (!result.can?.count) throw new Error('The demo recording contains no CAN messages')
  cachedCan = result.can
  return cachedCan
}

export async function loadDemoLog(signal: AbortSignal): Promise<RouteLog> {
  signal.throwIfAborted()
  if (cached) return cached
  const log = await parseRouteLog(await readDemoLog(signal), signal)
  prepareDemoLog(log)
  cached = log
  return log
}

export function prepareDemoLog(log: RouteLog) {
  // The segment starts just before its first periodic calibration and camera updates.
  // Seed that brief prefix from the same recording so playback and loops stay visible.
  for (const list of [log.frames, log.stateFrames]) {
    const initial = list?.find((frame) => frame.calibration?.rpyCalib.length === 3 && frame.roadSensor && frame.wideSensor)
    if (!initial || !list) continue
    for (const frame of list) {
      if (frame === initial) break
      frame.calibration = initial.calibration
      frame.roadSensor = initial.roadSensor
      frame.wideSensor = initial.wideSensor
    }
  }
}
