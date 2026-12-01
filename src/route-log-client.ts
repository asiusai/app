import type { RouteLog } from './route-log.ts'
import type { RouteLogData } from './route-log-data.ts'

const parse = <T>(bytes: Uint8Array, signal: AbortSignal, options: { summaryOnly?: boolean; inspect?: boolean; full: boolean; segment?: number; clipOffset?: number }) =>
  new Promise<T>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./route-log-worker.ts', import.meta.url), { type: 'module' })
    const cleanup = () => {
      worker.terminate()
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(signal.reason)
    }
    worker.onmessage = ({ data }) => {
      cleanup()
      data.error ? reject(new Error(data.error)) : resolve(data.result ?? data.log)
    }
    worker.onerror = () => {
      cleanup()
      reject(new Error('Could not read route log'))
    }
    signal.addEventListener('abort', abort, { once: true })
    const buffer = bytes.slice().buffer
    worker.postMessage({ buffer, ...options }, [buffer])
  })

export const parseRouteLog = (bytes: Uint8Array, signal: AbortSignal, summaryOnly = false, inspect = false, full = true) => parse<RouteLog>(bytes, signal, { summaryOnly, inspect, full })
export const parseRouteLogData = (bytes: Uint8Array, signal: AbortSignal, segment: number, full: boolean, clipOffset = 0) => parse<RouteLogData>(bytes, signal, { segment, full, clipOffset })
