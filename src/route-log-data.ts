import { createRouteInsights, type RouteInsights } from './route-insights.ts'
import { createRouteLogCollector, type RouteLog } from './route-log.ts'
import { createRouteCan, type RouteCanLog } from './route-can-data.ts'
import { forEachRouteLogEvent } from './route-log-events.ts'
import { Event } from './log-reader/capnp/log.capnp.ts'

export type RouteLogData = { log: RouteLog; insights: RouteInsights; can?: RouteCanLog }

function finalizeRouteLogData(
  logCollector: ReturnType<typeof createRouteLogCollector>,
  collector: ReturnType<typeof createRouteInsights>,
  canCollector: ReturnType<typeof createRouteCan> | undefined,
  full: boolean,
  collectionError: unknown,
): RouteLogData {
  if (collectionError && !logCollector.hasEvents()) throw collectionError
  const truncated = collectionError !== undefined
  const log = logCollector.finish(truncated)
  const can = canCollector?.finish(log.truncated)
  if (collectionError) {
    // Preserve complete events from an interrupted Zstandard tail only.
    const incomplete = collectionError instanceof Error && collectionError.message === 'unexpected EOF' && (collectionError as Error & { code?: number }).code === 5
    if (!incomplete || (full && !can?.count)) throw collectionError
  }
  return { log, insights: collector.finish(log.truncated), can }
}

// All collectors consume each event before its backing buffer is released.
export async function readRouteLogData(events: AsyncIterable<any>, segment: number, full: boolean, clipOffset = 0): Promise<RouteLogData> {
  const collector = createRouteInsights(segment, clipOffset, full)
  const canCollector = full ? createRouteCan(segment, clipOffset) : undefined
  const logCollector = createRouteLogCollector(false, false, full)
  let collectionError: unknown
  try {
    for await (const event of events) {
      collector.add(event)
      canCollector?.add(event)
      logCollector.add(event)
    }
  } catch (error) {
    collectionError = error
  }
  return finalizeRouteLogData(logCollector, collector, canCollector, full, collectionError)
}

export async function readRouteLogBuffer(bytes: Uint8Array, segment: number, full: boolean, clipOffset = 0): Promise<RouteLogData> {
  const collector = createRouteInsights(segment, clipOffset, full)
  const canCollector = full ? createRouteCan(segment, clipOffset) : undefined
  const logCollector = createRouteLogCollector(false, false, full)
  let collectionError: unknown
  try {
    await forEachRouteLogEvent(
      bytes,
      (event) => {
        collector.add(event)
        canCollector?.add(event)
        logCollector.add(event)
      },
      full,
      (which) => {
        if (which === Event.CAN) logCollector.countKind('Can')
      },
      canCollector?.addRawFrame,
      (timeSec, valid) => {
        collector.noteTime(timeSec)
        canCollector?.noteTime(timeSec)
        logCollector.noteEvent('Can', timeSec, valid)
      },
    )
  } catch (error) {
    collectionError = error
  }
  return finalizeRouteLogData(logCollector, collector, canCollector, full, collectionError)
}
