import type { RouteSummary } from './storage/schema.ts'
import { routeLogFrame, type RouteLog } from './route-log.ts'
import { summaryAlert } from './route-journey.ts'

export function routeOverlayFrame(log: RouteLog | undefined, camera: 'road' | 'wideRoad' | 'driver', absoluteTime: number, summary?: RouteSummary) {
  const found = log && routeLogFrame(log, camera, absoluteTime % 60)
  const frame = found && log.metric !== undefined ? { ...found, metric: log.metric } : found
  const alert = summaryAlert(summary, absoluteTime)
  return log?.source !== 'rlog' && summary?.events ? { ...frame, time: absoluteTime, alert: alert?.alert, alertSeverity: alert?.severity } : frame
}
