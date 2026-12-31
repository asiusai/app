import { Download, Video, X } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import type { RouteFile, RouteSummary } from './storage/schema.ts'
import type { RouteMediaClient } from './storage-video.ts'
import type { RouteLog } from './route-log.ts'
import type { Journey } from './route-journey.ts'
import { Button, IconButton } from './ui.tsx'

export type ExportCamera = { name: string; kind: 'road' | 'wideRoad' | 'driver'; files: (RouteFile | { segment: number })[] }
/** A bottom view in the export: the route map or a camera. */
export type ExportView = { kind: 'map' } | { kind: 'camera'; camera: ExportCamera }
export type RouteExportProps = {
  routeId: string
  storage?: { client: RouteMediaClient; owner: string }
  /** The Main camera. With `mainMap`, it still names the camera for overlay data. */
  camera: ExportCamera
  mainMap?: boolean
  insets?: { left?: ExportView; right?: ExportView }
  journey?: Journey
  start: number
  end: number
  rate: number
  overlays: boolean
  summary?: RouteSummary
  loadLog?: (segment: number, signal: AbortSignal) => Promise<RouteLog | undefined>
  /** Shows a labeled Export clip button while trim handles are active. */
  trimming?: boolean
  /** Called with true when an export starts and false when it ends. */
  onRunning?: (running: boolean) => void
}
export const RouteExport = memo(function RouteExport(props: RouteExportProps) {
  const request = useRef<AbortController | undefined>(undefined)
  const result = useRef<string | undefined>(undefined)
  const [progress, setProgress] = useState<number>()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  useEffect(
    () => () => {
      request.current?.abort()
      if (result.current) URL.revokeObjectURL(result.current)
    },
    [],
  )
  const running = progress !== undefined
  const { onRunning } = props
  useEffect(() => {
    if (!running) return
    onRunning?.(true)
    return () => onRunning?.(false)
  }, [running, onRunning])
  const download = () => {
    const link = document.createElement('a')
    link.href = result.current!
    link.download = `${props.routeId}.mp4`
    link.click()
  }
  const render = async () => {
    const abort = new AbortController()
    request.current = abort
    setProgress(0)
    setError('')
    try {
      const { renderRoute } = await import('./route-render.tsx')
      const blob = await renderRoute(props, abort.signal, setProgress)
      abort.signal.throwIfAborted()
      result.current = URL.createObjectURL(blob)
      setReady(true)
      download()
    } catch (error) {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request.current === abort) {
        setProgress(undefined)
        request.current = undefined
      }
    }
  }
  return (
    <div className="route-export-control">
      {props.trimming && progress === undefined ? (
        <Button className="route-export-pill" disabled={props.end <= props.start} onClick={() => (ready ? download() : void render())}>
          {ready ? <Video size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
          <span>{ready ? 'Download clip' : 'Export clip'}</span>
        </Button>
      ) : (
        <IconButton
          label={progress !== undefined ? `Cancel export (${Math.round(progress)}%)` : ready ? 'Download MP4' : 'Export MP4'}
          disabled={props.end <= props.start}
          onClick={() => (progress !== undefined ? request.current?.abort() : ready ? download() : void render())}
        >
          {progress !== undefined ? (
            <>
              <X size={13} />
              <small role="status">{Math.round(progress)}%</small>
            </>
          ) : ready ? (
            <Video size={19} />
          ) : (
            <Download size={19} />
          )}
        </IconButton>
      )}
      {error ? (
        <p role="alert" className="route-export-error">
          {error}
        </p>
      ) : null}
    </div>
  )
})
