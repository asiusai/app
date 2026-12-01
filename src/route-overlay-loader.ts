import { useEffect, useRef, useState } from 'react'
import type { RouteLog } from './route-log.ts'

type Loader = (segment: number, signal: AbortSignal) => Promise<RouteLog | undefined>
type Entry = { abort: AbortController; active: boolean; log?: RouteLog; error?: string }

// Keep an in-flight preload when it becomes the current segment. Results are
// keyed by segment so a ready overlay appears without clearing the old state first.
export function useRouteOverlayLog(load: Loader | undefined, segment: number, next: number | undefined, retry: number) {
  const requests = useRef(new Map<number, Entry>())
  const [snapshot, setSnapshot] = useState<{ load?: Loader; retry: number; entries: Map<number, Entry> }>({ retry, entries: new Map() })
  useEffect(() => {
    const entries = new Map<number, Entry>()
    requests.current = entries
    setSnapshot({ load, retry, entries: new Map() })
    return () => {
      for (const entry of entries.values()) entry.abort.abort()
    }
  }, [load, retry])
  useEffect(() => {
    if (!load) return
    const entries = requests.current
    const wanted = new Set(next === undefined ? [segment] : [segment, next])
    const publish = () => setSnapshot({ load, retry, entries: new Map(entries) })
    for (const [id, entry] of entries) {
      if (!wanted.has(id)) {
        entry.abort.abort()
        entries.delete(id)
      }
    }
    for (const id of wanted) {
      const existing = entries.get(id)
      if (existing && !(existing.error && !existing.active && id === segment)) continue
      const entry: Entry = { abort: new AbortController(), active: id === segment }
      entries.set(id, entry)
      void load(id, entry.abort.signal)
        .then((log) => {
          if (entry.abort.signal.aborted) return
          entries.set(id, { ...entry, log })
          publish()
        })
        .catch(() => {
          if (entry.abort.signal.aborted) return
          entries.set(id, { ...entry, error: 'Could not load overlays' })
          publish()
        })
    }
    publish()
  }, [load, segment, next, retry])
  const current = snapshot.load === load && snapshot.retry === retry ? snapshot.entries.get(segment) : undefined
  return { log: current?.log, error: current?.error ?? '' }
}
