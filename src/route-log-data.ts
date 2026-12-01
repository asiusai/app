import { createRouteInsights, type RouteInsights } from './route-insights.ts'
import { inspectRouteLog, type RouteLog } from './route-log.ts'
import { createRouteCan, type RouteCanLog } from './route-can-data.ts'

export type RouteLogData = { log: RouteLog; insights: RouteInsights; can?: RouteCanLog }

// All collectors consume each event before its backing buffer is released.
export async function readRouteLogData(events: AsyncIterable<any>, segment: number, full: boolean, clipOffset = 0): Promise<RouteLogData> {
  const collector = createRouteInsights(segment, clipOffset, full)
  const canCollector = full ? createRouteCan(segment, clipOffset) : undefined
  let collectionError: unknown
  async function* sharedEvents() {
    try {
      for await (const event of events) {
        collector.add(event)
        canCollector?.add(event)
        yield event
      }
    } catch (error) {
      collectionError = error
      throw error
    }
  }
  const log = await inspectRouteLog(sharedEvents(), undefined, false, false, full)
  const can = canCollector?.finish(log.truncated)
  if (collectionError) {
    // Preserve complete events from an interrupted Zstandard tail only.
    const incomplete = collectionError instanceof Error && collectionError.message === 'unexpected EOF' && (collectionError as Error & { code?: number }).code === 5
    if (!incomplete || (full && !can?.count)) throw collectionError
  }
  return { log, insights: collector.finish(log.truncated), can }
}
