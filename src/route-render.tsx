import { cameraKind } from './route-cameras.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { useCurrentFrame, useDelayRender } from 'remotion'
import { canRenderMediaOnWeb, renderMediaOnWeb } from '@remotion/web-renderer'
import type { RouteFile } from './storage/schema.ts'
import { storageVideoFiles } from './storage-video.ts'
import { RoutePlayback } from './route-playback.ts'
import { type RouteLog, type RouteLogFrame } from './route-log.ts'
import { routeOverlayFrame } from './route-overlay-frame.ts'
import { RouteVideoOverlay } from './route-video-overlay.tsx'
import type { RouteExportProps } from './route-export.tsx'
import { demoAssetUrl } from './demo-asset.ts'
import './routes.css'

export async function renderRoute(props: RouteExportProps, signal: AbortSignal, onProgress: (progress: number) => void) {
  const { camera, storage, demo, start, end, rate, overlays, loadLog, summary } = props
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  let playback: RoutePlayback | undefined
  let playbackError: Error | undefined
  const base = (camera.files[0]?.segment ?? 0) * 60
  const wait = async (condition: () => boolean) => {
    const deadline = performance.now() + 30000
    while (!condition()) {
      signal.throwIfAborted()
      if (playbackError || video.error) throw playbackError ?? new Error('Video decoding failed.')
      if (performance.now() > deadline) throw new Error('Video download timed out. Try again.')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    signal.throwIfAborted()
  }
  try {
    if (![start, end, rate].every(Number.isFinite) || start < base || end <= start || rate <= 0) throw new Error('Select a playable clip first.')
    const logs = new Map<number, RouteLog>()
    const overlayLog = async (segment: number) => {
      if (!overlays) return undefined
      const cached = logs.get(segment)
      if (cached) return cached
      signal.throwIfAborted()
      const log = await loadLog?.(segment, signal)
      signal.throwIfAborted()
      if (!log) throw new Error(`Overlay data for segment ${segment} is not uploaded. Upload its log or turn overlays off.`)
      logs.clear()
      logs.set(segment, log)
      return log
    }
    await overlayLog(Math.floor(start / 60))
    if (demo) {
      video.crossOrigin = 'anonymous'
      video.src = demoAssetUrl(camera.kind === 'driver' ? '/demo-driver.mp4' : camera.kind === 'wideRoad' ? '/demo-wide-road.mp4' : '/demo-road.mp4')
    } else if (storage) {
      playback = new RoutePlayback(
        video,
        storageVideoFiles(storage.client, storage.owner, camera.files as RouteFile[]),
        (error) => {
          playbackError = error
        },
        { hevcDecoder: props.softwareHevc ? 'software' : 'auto' },
      )
      await playback.start(start - base)
    } else throw new Error('Upload the recording before exporting.')
    await wait(() => video.readyState >= 2)
    const scale = Math.min(1, 1920 / video.videoWidth)
    const width = Math.floor((video.videoWidth * scale) / 2) * 2
    const height = Math.floor((video.videoHeight * scale) / 2) * 2
    const support = await canRenderMediaOnWeb({ container: 'mp4', videoCodec: 'h264', width, height, muted: true })
    if (!support.canRender) throw new Error('This browser cannot export H.264 MP4. Try a browser with WebCodecs support.')
    const fps = 20
    const overlayWidth = props.overlayWidth && props.overlayWidth > 0 ? props.overlayWidth : width
    const overlayHeight = (height / width) * overlayWidth
    const Composition = () => {
      const index = useCurrentFrame()
      const canvas = useRef<HTMLCanvasElement>(null)
      const { delayRender, continueRender, cancelRender } = useDelayRender()
      const [prepared, setPrepared] = useState<{ index: number; handle: number; telemetry?: RouteLogFrame; camera: 'road' | 'wideRoad' | 'driver' }>()
      useLayoutEffect(() => {
        const handle = delayRender('Decode route frame')
        let alive = true
        void (async () => {
          const absolute = Math.min(end - 0.001, start + (index / fps) * rate)
          video.currentTime = absolute - base
          await wait(() => !video.seeking && video.readyState >= 2)
          if (Math.abs(video.currentTime - (absolute - base)) > 0.1) throw new Error('The selected range contains missing video. Select a range with recorded footage.')
          const segment = Math.floor(absolute / 60)
          const log = await overlayLog(segment)
          if (!alive) return
          canvas.current!.getContext('2d')!.drawImage(video, 0, 0, width, height)
          const kind = demo ? camera.kind : cameraKind((camera.files.find((file) => file.segment === segment) as RouteFile | undefined)?.name ?? camera.name)
          setPrepared({ index, handle, camera: kind, telemetry: routeOverlayFrame(log, kind, absolute, summary) })
        })().catch((error) => {
          if (alive) cancelRender(error)
        })
        return () => {
          alive = false
          continueRender(handle)
        }
      }, [index, delayRender, continueRender, cancelRender])
      useLayoutEffect(() => {
        if (prepared?.index === index) continueRender(prepared.handle)
      }, [prepared, index, continueRender])
      return (
        <div className="route-video-frame" style={{ width, height, position: 'relative' }}>
          <canvas ref={canvas} width={width} height={height} style={{ position: 'absolute', inset: 0 }} />
          {overlays && prepared?.index === index ? (
            <div className="route-player" style={{ position: 'absolute', inset: 0, width: overlayWidth, height: overlayHeight, transform: `scale(${width / overlayWidth})`, transformOrigin: 'top left', background: 'transparent' }}>
              <RouteVideoOverlay frame={prepared.telemetry} camera={prepared.camera} width={overlayWidth} height={overlayHeight} telemetryLoaded />
            </div>
          ) : null}
        </div>
      )
    }
    const result = await renderMediaOnWeb({
      composition: { id: 'DriveClip', component: Composition, width, height, fps, durationInFrames: Math.ceil(((end - start) / rate) * fps) },
      container: 'mp4',
      videoCodec: 'h264',
      muted: true,
      signal,
      onProgress: ({ progress }) => onProgress(progress * 100),
    })
    return await result.getBlob()
  } finally {
    playback?.destroy()
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}
