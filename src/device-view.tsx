import { useVideoFullscreen } from './use-video-fullscreen.ts'
import { Camera } from 'lucide-react'
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { InCarVideo } from './in-car-video.ts'
import { InCarDisplay } from './in-car.tsx'
import { InCarStateBuffer, type InCarFrame } from './in-car-stream.ts'
import { getIceServers } from './turn.ts'
import { Button } from './ui.tsx'
import type { CameraName } from './webrtc.ts'
import type { DeviceHomeInfo } from './device-home.tsx'
import { useOnline } from './use-online.ts'
import { canUseLocalVideo, LocalVideoConnection } from './local-video.ts'
import { LiveCameraSwipe, LiveFullscreenOverlay } from './live-overlay.tsx'

export type LiveVideoFrame = { width: number; height: number; camera: CameraName; receivedAt: number }

export function nextLiveVideoFrame(previous: LiveVideoFrame | undefined, width: number, height: number, camera: CameraName, now: number, previousFrameAt: number): LiveVideoFrame {
  const stalled = now - previousFrameAt >= 1250
  if (!stalled && previous?.width === width && previous.height === height && previous.camera === camera) return previous
  return { width, height, camera, receivedAt: now }
}

const LiveView = memo(function LiveView({ client, device, connected, camera, local, onLocalRetry }: { client: AppClient; device: string; connected: boolean; camera: CameraName; local?: LocalVideoConnection; onLocalRetry?: () => void }) {
  const view = useRef<HTMLDivElement>(null)
  const fullscreen = useVideoFullscreen(view, useContext(LiveCameraSwipe))
  const cameraRef = useRef(camera)
  const [frame, setFrame] = useState<InCarFrame>()
  const [status, setStatus] = useState('Connecting to device')
  const [attempt, setAttempt] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const videoStream = useRef<InCarVideo>(undefined)
  const [videoFrame, setVideoFrame] = useState<LiveVideoFrame>()
  const lastFrameAt = useRef(0)
  const lastVideoAtRef = useRef(0)
  const [videoStatus, setVideoStatus] = useState('')
  const [videoError, setVideoError] = useState(false)
  const recovery = useRef({ retries: 0, failed: false })
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt explicitly retries; camera changes use the existing stream
  useEffect(() => {
    let generation = 0
    let wakeLock: WakeLockSentinel | undefined
    let watchdog: ReturnType<typeof setInterval> | undefined
    let reconnect: ReturnType<typeof setTimeout> | undefined
    let stalledRetry = false
    const stop = () => {
      generation++
      clearInterval(watchdog)
      clearTimeout(reconnect)
      watchdog = undefined
      reconnect = undefined
      videoStream.current?.stop()
      videoStream.current = undefined
      void wakeLock?.release().catch(() => {})
      wakeLock = undefined
      setFrame(undefined)
      setVideoFrame(undefined)
      lastFrameAt.current = 0
      setVideoStatus('')
    }
    const start = () => {
      stop()
      if ((!connectedRef.current && !local) || document.hidden) return
      const startedGeneration = generation
      const current = () => generation === startedGeneration
      const buffer = new InCarStateBuffer()
      const receiveState = (next: InCarFrame) => {
        if (!current()) return
        const buffered = buffer.update(next)
        setFrame(buffered)
        setStatus('')
      }
      const receiveVideo = (width: number, height: number, camera: CameraName) => {
        if (!current()) return
        recovery.current.retries = 0
        if (stalledRetry) {
          clearTimeout(reconnect)
          reconnect = undefined
          stalledRetry = false
        }
        const now = performance.now()
        const previousFrameAt = lastFrameAt.current
        lastFrameAt.current = now
        setVideoFrame((previous) => nextLiveVideoFrame(previous, width, height, camera, now, previousFrameAt))
        lastVideoAtRef.current = now
        setVideoStatus('')
      }
      void navigator.wakeLock
        ?.request('screen')
        .then((lock) => {
          if (current()) wakeLock = lock
          else void lock.release().catch(() => {})
        })
        .catch(() => {})
      if (canvas.current) {
        setVideoError(false)
        setVideoStatus('Connecting camera')
        const startedAt = performance.now()
        lastVideoAtRef.current = startedAt + 3000 // bound signaling and the wait for the first decoded frame (8 s with watchdog)
        const retry = (stalled = false, message = 'Camera unavailable', retryable = true) => {
          if (!current()) return
          if (!retryable || recovery.current.retries > 0) {
            recovery.current.failed = true
            stop()
            setVideoStatus(`${message.replace(/[.\s]+$/, '')}. Tap to retry.`)
            setVideoError(true)
            return
          }
          if (reconnect !== undefined) {
            if (!stalled) stalledRetry = false
            return
          }
          stalledRetry = stalled
          setVideoStatus('Reconnecting camera')
          reconnect = setTimeout(
            () => {
              reconnect = undefined
              if (current() && !document.hidden) {
                recovery.current.retries++
                setAttempt((value) => value + 1)
              }
            },
            Math.max(1500, 3000 - (performance.now() - startedAt)),
          )
        }
        videoStream.current = new InCarVideo(
          client,
          device,
          canvas.current,
          receiveVideo,
          (message) => {
            if (current()) setVideoStatus(message)
          },
          () => getIceServers(client, device),
          receiveState,
          (message, retryable) => retry(false, message, retryable),
          local,
        )
        videoStream.current.switchCamera(cameraRef.current)
        void videoStream.current.start()
        watchdog = setInterval(() => {
          // The hotspot join has its own native timeout. The stream gets its full startup window after it.
          if (videoStream.current?.waitingForLocalWifi) lastVideoAtRef.current = performance.now() + 15000
          else if (videoStream.current?.active && performance.now() - lastVideoAtRef.current > 5000) retry(true)
        }, 1000)
        return
      }
    }
    start()
    const visibility = () => {
      if (recovery.current.failed) return
      if (document.hidden || !videoStream.current?.active) start()
    }
    document.addEventListener('visibilitychange', visibility)
    const online = () => {
      if (!videoStream.current?.active && !recovery.current.failed) start()
    }
    window.addEventListener('online', online)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('online', online)
    }
  }, [client, device, attempt, local])
  useEffect(() => {
    if (recovery.current.failed) return
    if (connected && (!videoStream.current || !videoStream.current.active)) setAttempt((value) => value + 1)
  }, [connected])
  useEffect(() => {
    if (cameraRef.current === camera) return
    cameraRef.current = camera
    lastVideoAtRef.current = performance.now() + 3000
    lastFrameAt.current = 0
    setVideoFrame(undefined)
    setVideoError(false)
    setVideoStatus('Connecting camera')
    if (recovery.current.failed) {
      recovery.current = { retries: 0, failed: false }
      setAttempt((value) => value + 1)
    } else {
      recovery.current.retries = 0
      videoStream.current?.switchCamera(camera)
    }
  }, [camera])
  return (
    <div ref={view} data-fullscreen={fullscreen.fullscreen} className={`device-live-view video-fullscreen ${camera === 'driver' ? 'driver-camera' : ''}`} aria-label="Live view">
      <div className="video-fullscreen-content">
        <div
          className="device-live-stage"
          onPointerDown={fullscreen.onPointerDown}
          onPointerMove={fullscreen.onPointerMove}
          onPointerUp={fullscreen.onPointerUp}
          onPointerCancel={fullscreen.onPointerCancel}
          onClickCapture={fullscreen.onClickCapture}
          onDoubleClick={fullscreen.onDoubleClick}
        >
          <InCarDisplay
            frame={frame}
            lastFrameAt={lastFrameAt}
            status={!connected && !local ? 'Waiting for the device’s internet connection' : status}
            canvasRef={canvas}
            onRetry={() => {
              recovery.current = { retries: 0, failed: false }
              if (local?.released) onLocalRetry?.()
              else setAttempt((value) => value + 1)
            }}
            videoFrame={videoFrame}
            videoStatus={videoStatus}
            videoError={videoError}
          />
          {fullscreen.fullscreen ? <LiveFullscreenOverlay /> : null}
        </div>
      </div>
    </div>
  )
})

type Props = {
  client: AppClient
  device: string
  networkConnected: boolean
  home: DeviceHomeInfo
  camera: CameraName
  onControls: (section?: 'software' | 'network') => void
}

// The camera view of Home's top section. It streams while shown.
export function DeviceView({ client, device, networkConnected, home, camera, onControls }: Props) {
  const pane = useRef<HTMLElement>(null)
  const previousCamera = useRef(camera)
  useEffect(() => {
    const previous = previousCamera.current
    previousCamera.current = camera
    if (previous === camera || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const order = ['road', 'wideRoad', 'driver']
    const offset = order.indexOf(camera) > order.indexOf(previous) ? 24 : -24
    const motion = pane.current?.animate(
      [
        { transform: `translateY(${offset}px)`, opacity: 0.6 },
        { transform: 'translateY(0)', opacity: 1 },
      ],
      { duration: 220, easing: 'ease-out' },
    )
    return () => motion?.cancel()
  }, [camera])
  const online = useOnline()
  const [stopped, setStopped] = useState(() => !networkConnected)
  useEffect(() => {
    if (networkConnected && online) {
      setStopped(false)
      return
    }
    // A brief relay reconnect need not interrupt a healthy peer-to-peer stream.
    const timer = setTimeout(() => setStopped(true), online ? 10000 : 0)
    return () => clearTimeout(timer)
  }, [networkConnected, online])
  // The device hotspot starts only from the user's tap. Leaving this view releases it.
  const [local, setLocal] = useState<LocalVideoConnection>()
  useEffect(() => () => void local?.release(), [local])
  const startLocal = useCallback(() => setLocal(new LocalVideoConnection(client, device)), [client, device])
  const offline = !online || !networkConnected
  const liveReady = home.features ? home.features.live : true
  const live = liveReady && (local !== undefined || (!stopped && online && home.connected))
  return (
    <section ref={pane} className="device-camera-pane" aria-label="Device live view">
      {live ? (
        <LiveView client={client} device={device} connected={networkConnected} camera={camera} local={local} onLocalRetry={startLocal} />
      ) : (
        <div className="device-live-idle">
          <Camera size={34} className="text-[var(--sheet-muted)]" aria-hidden="true" />
          <p>{!home.connected ? 'Device not connected' : !liveReady ? 'Waiting for camera…' : !online ? 'Connect this phone or browser to the internet to see live video.' : !networkConnected ? 'Connect the device to the internet to see live video.' : 'Connecting video'}</p>
          {home.connected && liveReady && offline && canUseLocalVideo(client, device) ? (
            <Button variant="primary" onClick={startLocal}>
              Use device Wi-Fi
            </Button>
          ) : null}
          {home.connected && liveReady && online && !networkConnected ? (
            <Button variant={canUseLocalVideo(client, device) ? 'secondary' : 'primary'} onClick={() => onControls('network')}>
              Open network settings
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
