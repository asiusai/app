import { useEffect, useState } from 'react'
import { type RouteCanLog } from './route-can-data.ts'
import type { RouteLogCache } from './route-log-cache.ts'
import type { RouteBrowserFile } from './route-files.tsx'
import { CanPanels } from './can-panels.tsx'
import { useCanDbc } from './use-can-dbc.ts'

export type RouteCabanaSource = { files: RouteBrowserFile[]; cache: RouteLogCache; loading?: boolean }

export default function RouteCabana({ source, time, onSeek, onDbc }: { source: RouteCabanaSource; time: number; onSeek: (time: number) => void; onDbc?: (name: string | undefined) => void }) {
  const loader = source.cache
  const [loaded, setLoaded] = useState<{ path: string; log: RouteCanLog; loader: RouteLogCache }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const maxSegment = source.files.reduce((max, candidate) => Math.max(max, candidate.segment), 0)
  const segment = Math.min(Math.floor(Math.max(0, time) / 60), source.files.length ? maxSegment : Math.floor(Math.max(0, time) / 60))
  const file = source.files.find((file) => file.segment === segment)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry must restart the segment download and parser.
  useEffect(() => {
    setError('')
    if (!file) return
    const abort = new AbortController()
    void loader
      .load(file, abort.signal, 'can')
      .then((log) => {
        if (!abort.signal.aborted && log) setLoaded({ path: file.path, log, loader })
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
      })
    return () => abort.abort()
  }, [file, loader, retry])
  const log = file ? loader.get(file, 'can') : undefined
  const catalog = log ?? (loaded?.loader === loader && source.files.some((file) => file.path === loaded.path) ? loaded.log : undefined)
  const next = source.files.find((candidate) => candidate.segment === segment + 1)
  const previous = source.files.find((candidate) => candidate.segment === segment - 1)
  useEffect(() => {
    if (!log) return
    const abort = new AbortController()
    // Prefetch forward first, then prepare backward scrubbing. One speculative
    // worker at a time leaves capacity for video decoding and the current seek.
    void (async () => {
      for (const candidate of [next, previous]) {
        if (!candidate || abort.signal.aborted) continue
        await loader.load(candidate, abort.signal, 'can').catch(() => {})
      }
    })()
    return () => abort.abort()
  }, [log, next, previous, loader])
  const dbcState = useCanDbc(catalog?.fingerprint)
  const dbc = dbcState?.dbc
  useEffect(() => {
    onDbc?.(dbc?.name)
    return () => onDbc?.(undefined)
  }, [dbc?.name, onDbc])
  const missing = !source.loading && !file
  const loading = !log && !missing && !error
  return (
    <CanPanels
      messages={catalog?.messages}
      dbc={dbc}
      time={time}
      ready={!!log}
      onSeek={onSeek}
      loading={loading ? 'Loading CAN messages…' : undefined}
      error={error}
      onRetry={() => setRetry((value) => value + 1)}
      notice={log?.truncated ? 'Recording ended early. Showing complete CAN frames.' : dbcState?.error}
      empty={missing ? (source.files.length ? 'No uploaded rlog for this segment.' : 'Upload an rlog from the route’s Files section to use Cabana.') : undefined}
    />
  )
}
