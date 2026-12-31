import { forEachLogEvent, getEventKindName, toJSON } from './log-reader/index.ts'
import { createRouteLogCollector } from './route-log.ts'
import { readRouteLogBuffer } from './route-log-data.ts'

self.onmessage = async ({ data }: MessageEvent<{ buffer: ArrayBuffer; summaryOnly: boolean; inspect: boolean; full: boolean; segment?: number; clipOffset?: number }>) => {
  try {
    const bytes = new Uint8Array(data.buffer)
    if (data.segment !== undefined) {
      self.postMessage({ result: await readRouteLogBuffer(bytes, data.segment, data.full, data.clipOffset) })
    } else {
      const collector = createRouteLogCollector(data.summaryOnly, data.inspect, data.full)
      let truncated = false
      try {
        await forEachLogEvent(
          bytes,
          (event) => collector.add(toJSON(event)),
          (which) => {
            const kind = getEventKindName(which)
            return kind === undefined || collector.needsKind(kind)
          },
          (which) => {
            const kind = getEventKindName(which)
            if (kind) collector.countKind(kind)
          },
        )
      } catch (error) {
        if (!collector.hasEvents()) throw error
        truncated = true
      }
      self.postMessage({ log: collector.finish(truncated) })
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
