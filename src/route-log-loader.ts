import { useCallback, useMemo } from 'react'
import type { RouteBrowserFile } from './route-files.tsx'
import { parseRouteLogData } from './route-log-client.ts'
import { RouteLogCache } from './route-log-cache.ts'

type Read = (file: RouteBrowserFile, signal: AbortSignal) => Promise<Uint8Array>
const caches = new WeakMap<Read, RouteLogCache>()
export function getRouteLogCache(read: Read) {
  let cache = caches.get(read)
  if (!cache) {
    cache = new RouteLogCache(async (file, signal) => {
      if (file.size > 128 * 1024 * 1024) throw new Error('This log exceeds the 128 MB download limit.')
      const bytes = await read(file, signal)
      signal.throwIfAborted()
      if (bytes.byteLength > 128 * 1024 * 1024) throw new Error('This log exceeds the 128 MB download limit.')
      return parseRouteLogData(bytes, signal, file.segment, file.name.startsWith('rlog'))
    })
    caches.set(read, cache)
  }
  return cache
}

export function useRouteLogLoader(files: RouteBrowserFile[], read: Read) {
  const available = useMemo(() => files.filter((file) => /^[qr]log(\.|$)/.test(file.name) && file.storage?.uploadedAt), [files])
  const segments = useMemo(() => [...new Set(available.map((file) => file.segment))].sort((a, b) => a - b), [available])
  const cache = getRouteLogCache(read)
  const select = useCallback(
    (segment: number, useRlog: boolean) => {
      const candidates = available.filter((file) => file.segment === segment)
      return (useRlog ? candidates.find((file) => file.name.startsWith('rlog')) : undefined) ?? candidates.find((file) => file.name.startsWith('qlog'))
    },
    [available],
  )
  const loadLog = useCallback(
    async (segment: number, signal: AbortSignal, useRlog = true) => {
      const file = select(segment, useRlog)
      return file ? cache.load(file, signal, 'log') : undefined
    },
    [select, cache],
  )
  const loadInsights = useCallback(
    async (segment: number, signal: AbortSignal, useRlog: boolean) => {
      const file = select(segment, useRlog)
      return file ? cache.load(file, signal, 'insights') : undefined
    },
    [select, cache],
  )
  const getInsights = useCallback(
    (segment: number, useRlog: boolean) => {
      const file = select(segment, useRlog)
      return file ? cache.get(file, 'insights') : undefined
    },
    [select, cache],
  )
  return { segments, loadLog, loadInsights, getInsights, cache, hasRlogs: available.some((file) => file.name.startsWith('rlog')) }
}
export type RouteLogLoader = ReturnType<typeof useRouteLogLoader>
