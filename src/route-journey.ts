import type { RouteSummary } from './storage/schema.ts'
import type { RouteGpsPoint, RouteLog, RouteTelemetry } from './route-log.ts'

export type Journey = ReturnType<typeof routeJourney>
export type JourneyInterval = { start: number; end: number; state: 'engaged' | 'override' | 'alert' | 'disengaged'; alert?: string }

/**
 * The map in a bottom corner of the video, as shares of the corner width. Playback on every
 * platform and clip export draw it alike. Marker sizes include their border.
 */
export const insetMap = { padding: 0.05, line: 0.012, endpoint: 0.035, endpointBorder: 0.007, playhead: 0.05, playheadBorder: 0.007 }

// Logs use monotonic device timestamps; the encoder index anchors each minute
// to the video. Never use wall-clock time to align recorded telemetry.
export function routeJourney(logs: Map<number, RouteLog>, start: number, duration: number) {
  const gps: RouteGpsPoint[] = []
  const telemetry: RouteTelemetry[] = []
  for (const [segment, log] of logs) {
    const origin = log.origins.road ?? log.origins.wideRoad ?? log.origins.driver
    if (origin === undefined) continue
    const offset = segment * 60 - start - origin
    const within = (time: number) => time >= -0.5 && time <= duration
    gps.push(...log.gps.map((point) => ({ ...point, time: point.time + offset })).filter((point) => within(point.time)))
    telemetry.push(...log.telemetry.map((sample) => ({ ...sample, time: sample.time + offset })).filter((sample) => within(sample.time)))
  }
  gps.sort((a, b) => a.time - b.time)
  telemetry.sort((a, b) => a.time - b.time)
  const intervals: JourneyInterval[] = []
  let meters = 0
  let speedSeconds = 0
  let stateSeconds = 0
  let engagedSeconds = 0
  for (let index = 0; index + 1 < telemetry.length; index++) {
    const sample = telemetry[index]
    const next = telemetry[index + 1]
    const start = Math.max(0, sample.time)
    const end = Math.min(duration, next.time)
    const dt = end - start
    // Missing sections must not become straight lines or engaged time.
    if (dt <= 0 || dt > 2.5) continue
    if (sample.speed !== undefined && next.speed !== undefined) {
      meters += ((sample.speed + next.speed) / 2 / 3.6) * dt
      speedSeconds += dt
    }
    if (sample.enabled === undefined) continue
    stateSeconds += dt
    if (sample.enabled) engagedSeconds += dt
    const state = sample.alert ? 'alert' : sample.overriding ? 'override' : sample.enabled ? 'engaged' : 'disengaged'
    const previous = intervals.at(-1)
    if (previous && previous.state === state && previous.alert === sample.alert && start - previous.end < 0.05) previous.end = end
    else intervals.push({ start, end, state, alert: sample.alert })
  }
  const paths: RouteGpsPoint[][] = []
  for (const point of gps) {
    const path = paths.at(-1)
    const previous = path?.at(-1)
    // Exclude implausible jumps as well as gaps in GPS reception.
    if (!previous || point.time - previous.time > 5 || distance(previous, point) > Math.max(100, (point.time - previous.time) * 85)) paths.push([point])
    else path!.push(point)
  }
  return { gps, paths, telemetry, intervals, meters: speedSeconds ? meters : undefined, engaged: stateSeconds ? engagedSeconds / stateSeconds : undefined, speedSeconds, stateSeconds }
}

function distance(a: RouteGpsPoint, b: RouteGpsPoint) {
  const radians = Math.PI / 180
  const h = Math.sin(((b.latitude - a.latitude) * radians) / 2) ** 2 + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin(((b.longitude - a.longitude) * radians) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export function journeyPosition(points: RouteGpsPoint[], time: number) {
  let low = 0
  let high = points.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (points[middle].time <= time) low = middle + 1
    else high = middle - 1
  }
  const point = points[high]
  if (!point || time - point.time > 2.5) return undefined
  const next = points[high + 1]
  if (!next || next.time - point.time > 2.5 || distance(point, next) > 200) return point
  const fraction = (time - point.time) / (next.time - point.time)
  return { ...point, latitude: point.latitude + (next.latitude - point.latitude) * fraction, longitude: point.longitude + (next.longitude - point.longitude) * fraction }
}

// The device summary is the fixed source for the whole route. Segment logs
// supply only the selected video's detailed overlays.
export function summaryJourney(summary: RouteSummary | undefined, base = 0): Journey {
  const gps = (summary?.coords ?? []).map(([time, latitude, longitude]) => ({ time: time - base, latitude, longitude, accuracy: 0 }))
  const paths: RouteGpsPoint[][] = []
  for (const point of gps) {
    const path = paths.at(-1)
    const previous = path?.at(-1)
    if (!previous || point.time - previous.time > 5 || distance(previous, point) > Math.max(100, (point.time - previous.time) * 85)) paths.push([point])
    else path!.push(point)
  }
  const intervals = (summary?.events ?? []).map((event) => ({ ...event, start: event.start - base, end: event.end - base }))
  return {
    gps,
    paths,
    intervals,
    telemetry: [],
    meters: summary?.distanceMeters ?? undefined,
    engaged: summary?.engagedSeconds != null && summary.durationSeconds ? summary.engagedSeconds / summary.durationSeconds : undefined,
    speedSeconds: 0,
    stateSeconds: 0,
  }
}

export function summaryAlert(summary: RouteSummary | undefined, time: number) {
  const events = summary?.events ?? []
  let low = 0,
    high = events.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (events[mid].start <= time) low = mid + 1
    else high = mid - 1
  }
  const event = events[high]
  return event && time < event.end && event.state === 'alert' ? event : undefined
}
