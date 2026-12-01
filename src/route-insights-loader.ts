import { useEffect, useMemo, useState } from 'react'
import type { RouteInsights } from './route-insights.ts'
import type { RouteLogLoader } from './route-log-loader.ts'

export function useRouteInsights({ segments, loadInsights, getInsights }: RouteLogLoader, active: boolean, useRlog: boolean) {
  // Read completed overlay/preload results before the first graph render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reopening graphs includes segments loaded while the tab was hidden.
  const cached = useMemo(() => segments.flatMap((segment) => getInsights(segment, useRlog) ?? []), [segments, getInsights, useRlog, active])
  const [snapshot, setSnapshot] = useState<{ source: typeof loadInsights; useRlog: boolean; results: RouteInsights[] }>({ source: loadInsights, useRlog, results: [] })
  const [errors, setErrors] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly restarts failed log reads.
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    setErrors([])
    const loaded = new Map(cached.map((result) => [result.segment, result]))
    const publish = () => setSnapshot({ source: loadInsights, useRlog, results: [...loaded.values()].sort((a, b) => a.segment - b.segment) })
    publish()
    void (async () => {
      for (const segment of segments) {
        if (loaded.has(segment)) continue
        try {
          const result = await loadInsights(segment, abort.signal, useRlog)
          abort.signal.throwIfAborted()
          if (result) loaded.set(segment, result)
          publish()
        } catch (error) {
          if (abort.signal.aborted) return
          setErrors((previous) => [...previous, `Segment ${segment}: ${error instanceof Error ? error.message : String(error)}`])
        }
      }
      if (!abort.signal.aborted) publish()
    })()
    return () => abort.abort()
  }, [segments, loadInsights, active, useRlog, retry, cached])
  return { results: snapshot.source === loadInsights && snapshot.useRlog === useRlog && snapshot.results.length >= cached.length ? snapshot.results : cached, errors, retry: () => setRetry((value) => value + 1) }
}
