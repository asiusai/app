import { Download, Video, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RouteFile, RouteSummary } from './storage/schema.ts'
import type { RouteMediaClient } from './storage-video.ts'
import type { RouteLog } from './route-log.ts'
import { IconButton } from './ui.tsx'

export type RouteExportProps = {
  storage?: { client: RouteMediaClient; owner: string }
  demo?: boolean
  camera: { name: string; kind: 'road' | 'wideRoad' | 'driver'; files: (RouteFile | { segment: number })[] }
  start: number
  end: number
  rate: number
  overlays: boolean
  summary?: RouteSummary
  overlayWidth?: number
  softwareHevc?: boolean
  loadLog?: (segment: number, signal: AbortSignal) => Promise<RouteLog | undefined>
}
export function RouteExport(props: RouteExportProps) {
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
  const download = () => {
    const link = document.createElement('a')
    link.href = result.current!
    link.download = `drive-${props.camera.kind}-${Math.round(props.start)}-${Math.round(props.end)}.mp4`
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
      {error ? (
        <p role="alert" className="route-export-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}
