import type { RouteBrowserFile } from './route-files.tsx'
import type { RouteLogData } from './route-log-data.ts'
import { RouteFileRequests, routeFileKey } from './route-file-cache.ts'

type Part = keyof RouteLogData
type Entry = { insights: RouteLogData['insights']; details?: Omit<RouteLogData, 'insights'>; detailUse: number }

// One entry and one in-flight parser per authorized file revision. Keep compact
// graphs after evicting the larger CAN and overlay data from that same entry.
export class RouteLogCache {
  private entries = new Map<string, Entry>()
  private requests: RouteFileRequests<RouteLogData>
  private detailRequests = new Map<string, number>()
  private clock = 0

  constructor(read: (file: RouteBrowserFile, signal: AbortSignal) => Promise<RouteLogData>) {
    this.requests = new RouteFileRequests(async (file, signal) => {
      const data = await read(file, signal)
      signal.throwIfAborted()
      const key = routeFileKey(file)
      this.entries.delete(key)
      this.entries.set(key, { insights: data.insights, details: { log: data.log, can: data.can }, detailUse: this.detailRequests.has(key) ? ++this.clock : 0 })
      this.trim()
      return data
    })
  }

  get<P extends Part>(file: RouteBrowserFile, part: P): RouteLogData[P] | undefined {
    const key = routeFileKey(file)
    const entry = this.entries.get(key)
    if (!entry) return
    const value = part === 'insights' ? entry.insights : part === 'can' ? entry.details?.can : entry.details?.log
    if (value) {
      this.entries.delete(key)
      this.entries.set(key, entry)
      if (part !== 'insights') entry.detailUse = ++this.clock
    }
    return value as RouteLogData[P] | undefined
  }

  async load<P extends Part>(file: RouteBrowserFile, signal: AbortSignal, part: P): Promise<RouteLogData[P]> {
    signal.throwIfAborted()
    const cached = this.get(file, part)
    if (cached) return cached
    const key = routeFileKey(file)
    if (part !== 'insights') this.detailRequests.set(key, (this.detailRequests.get(key) ?? 0) + 1)
    try {
      return (await this.requests.load(file, signal))[part]
    } finally {
      if (part !== 'insights') {
        const count = this.detailRequests.get(key)! - 1
        if (count) this.detailRequests.set(key, count)
        else this.detailRequests.delete(key)
      }
    }
  }

  private trim() {
    let samples = [...this.entries.values()].reduce((sum, entry) => sum + Object.values(entry.insights.series).reduce((count, points) => count + points.length, 0), 0)
    const oldest = [...this.entries].sort(([, a], [, b]) => Number(!!a.details && a.detailUse > 0) - Number(!!b.details && b.detailUse > 0))
    for (const [key, entry] of oldest) {
      if (this.entries.size <= 128 && samples <= 1_000_000) break
      samples -= Object.values(entry.insights.series).reduce((count, points) => count + points.length, 0)
      this.entries.delete(key)
    }
    // Graph-only reads must not evict detail data currently used for playback.
    const detailed = [...this.entries.values()].filter((entry) => entry.details).sort((a, b) => a.detailUse - b.detailUse)
    let canFrames = detailed.reduce((sum, entry) => sum + (entry.details!.can?.count ?? 0), 0)
    let overlayFrames = detailed.reduce((sum, entry) => sum + entry.details!.log.frames.length + (entry.details!.log.stateFrames?.length ?? 0), 0)
    let count = detailed.length
    for (const entry of detailed) {
      if (count <= 3 && canFrames <= 1_500_000 && overlayFrames <= 14400) break
      canFrames -= entry.details!.can?.count ?? 0
      overlayFrames -= entry.details!.log.frames.length + (entry.details!.log.stateFrames?.length ?? 0)
      count--
      entry.details = undefined
    }
  }
}
