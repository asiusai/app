import type { RouteLog } from './route-log.ts'
import type { RouteLogData } from './route-log-data.ts'

const MAX_WORKERS = Math.min(4, typeof navigator !== 'undefined' ? Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)) : 2)
const IDLE_TIMEOUT_MS = 30_000

type IdleEntry = { worker: Worker; timer: ReturnType<typeof setTimeout> }
const idleWorkers: IdleEntry[] = []

const acquireWorker = (): Worker => {
  const entry = idleWorkers.pop()
  if (entry) {
    clearTimeout(entry.timer)
    return entry.worker
  }
  return new Worker(new URL('./route-log-worker.ts', import.meta.url), { type: 'module' })
}

const releaseWorker = (worker: Worker) => {
  worker.onmessage = null
  worker.onerror = null
  if (idleWorkers.length >= MAX_WORKERS) {
    worker.terminate()
    return
  }
  const entry: IdleEntry = {
    worker,
    timer: setTimeout(() => {
      const idx = idleWorkers.indexOf(entry)
      if (idx !== -1) idleWorkers.splice(idx, 1)
      worker.terminate()
    }, IDLE_TIMEOUT_MS),
  }
  idleWorkers.push(entry)
}

const parse = <T>(bytes: Uint8Array, signal: AbortSignal, options: { summaryOnly?: boolean; inspect?: boolean; full: boolean; segment?: number; clipOffset?: number }) =>
  new Promise<T>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = acquireWorker()
    const detach = () => {
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      detach()
      worker.terminate()
      reject(signal.reason)
    }
    worker.onmessage = ({ data }) => {
      detach()
      releaseWorker(worker)
      data.error ? reject(new Error(data.error)) : resolve(data.result ?? data.log)
    }
    worker.onerror = () => {
      detach()
      worker.terminate()
      reject(new Error('Could not read route log'))
    }
    signal.addEventListener('abort', abort, { once: true })
    const buffer = bytes.slice().buffer
    worker.postMessage({ buffer, ...options }, [buffer])
  })

export const parseRouteLog = (bytes: Uint8Array, signal: AbortSignal, summaryOnly = false, inspect = false, full = true) => parse<RouteLog>(bytes, signal, { summaryOnly, inspect, full })
export const parseRouteLogData = (bytes: Uint8Array, signal: AbortSignal, segment: number, full: boolean, clipOffset = 0) => parse<RouteLogData>(bytes, signal, { segment, full, clipOffset })
