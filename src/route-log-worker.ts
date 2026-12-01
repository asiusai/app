import { LogReader } from './log-reader/index.ts'
import { inspectRouteLog } from './route-log.ts'
import { readRouteLogData } from './route-log-data.ts'
import { routeLogEvents } from './route-log-events.ts'

self.onmessage = async ({ data }: MessageEvent<{ buffer: ArrayBuffer; summaryOnly: boolean; inspect: boolean; full: boolean; segment?: number; clipOffset?: number }>) => {
  try {
    const stream = new Blob([data.buffer]).stream()
    const events = data.segment !== undefined ? routeLogEvents(stream) : LogReader(stream)
    if (data.segment !== undefined) self.postMessage({ result: await readRouteLogData(events, data.segment, data.full, data.clipOffset) })
    else self.postMessage({ log: await inspectRouteLog(events, undefined, data.summaryOnly, data.inspect, data.full) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
