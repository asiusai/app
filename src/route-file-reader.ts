import { useMemo } from 'react'
import type { RouteBrowserFile } from './route-files.tsx'
import { RouteFileCache } from './route-file-cache.ts'

type Read = (file: RouteBrowserFile, signal: AbortSignal) => Promise<Uint8Array>
export function useRouteFileReader(read: Read): Read {
  return useMemo(() => {
    const cache = new RouteFileCache(read, (bytes) => bytes.byteLength, 64 * 1024 * 1024, 6)
    return (file: RouteBrowserFile, signal: AbortSignal) => (/^[qr]log(?:\.|$)/.test(file.name) ? cache.load(file, signal) : read(file, signal))
  }, [read])
}
