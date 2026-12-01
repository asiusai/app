import { parseRouteLog, parseRouteLogData } from './route-log-client.ts'
import type { RouteCanLog } from './route-can-data.ts'
import type { RouteLog } from './route-log.ts'
import { RouteFileCache } from './route-file-cache.ts'

const rawLogs = new RouteFileCache(
  async (_file, signal) => {
    const response = await fetch('/demo-route-rlog.zst', { signal })
    if (!response.ok) throw new Error('Could not load demo driving data')
    return new Uint8Array(await response.arrayBuffer())
  },
  (bytes) => bytes.byteLength,
  64 * 1024 * 1024,
)

export const readDemoLog = (signal: AbortSignal) => rawLogs.load({ path: '/demo-route-rlog.zst', name: 'rlog.zst', segment: 0, size: 0 }, signal)

let cached: RouteLog | undefined
let cachedCan: RouteCanLog | undefined

export async function loadDemoCan(signal: AbortSignal): Promise<RouteCanLog> {
  signal.throwIfAborted()
  if (cachedCan) return cachedCan
  const result = await parseRouteLogData(await readDemoLog(signal), signal, 0, true, 30)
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
  // The bundled videos start 30 seconds into the original segment. Encoder
  // timestamps retain that segment's origin, even though the log is cropped.
  for (const camera of ['road', 'wideRoad', 'driver'] as const) {
    const origin = log.origins[camera]
    if (origin === undefined) continue
    const firstTime = log.frames[0]?.time ?? origin + 30
    // Camera timestamp rounding differs by microseconds at the clip boundary.
    log.origins[camera] = Math.abs(firstTime - origin - 30) < 0.001 ? Math.max(firstTime, origin + 30) : origin + 30
  }
  // This cropped clip starts just before its first periodic calibration update.
  // Seed that brief prefix from the same recording so each loop stays visible.
  const initial = log.frames.find((frame) => frame.calibration?.rpyCalib.length === 3 && frame.roadSensor && frame.wideSensor)
  if (initial) {
    for (const frame of log.frames) {
      if (frame === initial) break
      frame.calibration = initial.calibration
      frame.roadSensor = initial.roadSensor
      frame.wideSensor = initial.wideSensor
    }
  }
}
