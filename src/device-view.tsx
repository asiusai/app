import { useVideoFullscreen } from './use-video-fullscreen.ts'
import { Camera, SwitchCamera, Maximize, Minimize, X } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { InCarVideo } from './in-car-video.ts'
import { InCarDisplay } from './in-car.tsx'
import { InCarStateBuffer, type InCarFrame } from './in-car-stream.ts'
import { getIceServers } from './turn.ts'
import { Button } from './ui.tsx'
import type { AthenaCamera } from './webrtc.ts'
import type { DeviceHomeInfo } from './device-home.tsx'
import { readLiveViewPreferences, saveLiveViewPreferences } from './live-view-preferences.ts'
import { useOnline } from './use-online.ts'
import { LiveLightingSettings } from './live-lighting.tsx'

const LiveView = memo(function LiveView({ client, device, connected, ignition, onClose }: { client: AppClient; device: string; connected: boolean; ignition?: boolean | null; onClose: () => void }) {
  const view = useRef<HTMLDivElement>(null)
  const fullscreen = useVideoFullscreen(view)
  const cameras = ['road', 'wideRoad', 'driver'] as const
  const [camera, setCamera] = useState<AthenaCamera>(() => readLiveViewPreferences(device).camera)
  const nextCamera = cameras[(cameras.indexOf(camera) + 1) % cameras.length]!
  const label = (value: AthenaCamera) => (value === 'wideRoad' ? 'Wide' : value === 'driver' ? 'Driver' : 'Road')
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const [frame, setFrame] = useState<InCarFrame>()
  const [status, setStatus] = useState('Connecting to device')
  const [attempt, setAttempt] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const videoStream = useRef<InCarVideo>(undefined)
  const [videoFrame, setVideoFrame] = useState<{ width: number; height: number; camera: AthenaCamera; receivedAt: number }>()
  const lastFrameAt = useRef(0)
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
    let lastVideoAt = 0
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
      setVideoStatus('')
    }
    const start = () => {
      stop()
      if (!connectedRef.current || document.hidden) return
      const startedGeneration = generation
      const current = () => generation === startedGeneration
      const buffer = new InCarStateBuffer()
      const receiveState = (next: InCarFrame) => {
        if (!current()) return
        const buffered = buffer.update(next)
        setFrame(buffered)
        setStatus('')
      }
      const receiveVideo = (width: number, height: number, camera: AthenaCamera) => {
        if (!current()) return
        recovery.current.retries = 0
        if (stalledRetry) {
          clearTimeout(reconnect)
          reconnect = undefined
          stalledRetry = false
        }
        lastFrameAt.current = performance.now()
        setVideoFrame((previous) => (previous?.width === width && previous.height === height && previous.camera === camera ? previous : { width, height, camera, receivedAt: lastFrameAt.current }))
        lastVideoAt = performance.now()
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
        lastVideoAt = startedAt + 15000 // bound signaling and the wait for the first decoded frame
        const retry = (stalled = false, message = 'Camera did not send video', retryable = true) => {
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
            Math.max(2000, 10000 - (performance.now() - startedAt)),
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
        )
        videoStream.current.switchCamera(cameraRef.current)
        void videoStream.current.start()
        watchdog = setInterval(() => {
          if (videoStream.current?.active && performance.now() - lastVideoAt > 5000) retry(true)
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
  }, [client, device, attempt])
  useEffect(() => {
    if (recovery.current.failed) return
    if (connected && (!videoStream.current || !videoStream.current.active)) setAttempt((value) => value + 1)
  }, [connected])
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
            status={!connected ? 'Waiting for the device’s internet connection' : status}
            canvasRef={canvas}
            onRetry={() => {
              recovery.current = { retries: 0, failed: false }
              setAttempt((value) => value + 1)
            }}
            videoFrame={videoFrame}
            videoStatus={videoStatus}
            videoError={videoError}
          />
        </div>
        <div className="device-view-actions" aria-label="Live view controls">
          <Button
            className="camera-cycle-toggle"
            aria-label={`Camera: ${label(camera)}. Switch to ${label(nextCamera)}`}
            title={`${label(camera)} camera. Switch to ${label(nextCamera)}`}
            onClick={() => {
              setCamera(nextCamera)
              saveLiveViewPreferences(device, { camera: nextCamera })
              cameraRef.current = nextCamera
              videoStream.current?.switchCamera(nextCamera)
              setVideoFrame(undefined)
            }}
          >
            <SwitchCamera size={22} />
          </Button>
          <LiveLightingSettings client={client} device={device} ignition={ignition} container={view} />
          <Button className="live-fullscreen-toggle" aria-label={fullscreen.fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title={fullscreen.fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={fullscreen.toggle}>
            {fullscreen.fullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
          </Button>
        </div>
        <Button
          className="live-close-toggle"
          aria-label="Close live view"
          title="Close live view"
          onClick={() => {
            fullscreen.exit()
            onClose()
          }}
        >
          <X size={20} />
        </Button>
      </div>
    </div>
  )
})

type Props = {
  client: AppClient
  device: string
  networkConnected: boolean
  home: DeviceHomeInfo
  playing: boolean
  onPlayingChange: (playing: boolean) => void
  onControls: (section?: 'software' | 'network') => void
}

export function DeviceView({ client, device, networkConnected, home, playing, onPlayingChange, onControls }: Props) {
  const close = useCallback(() => onPlayingChange(false), [onPlayingChange])
  const online = useOnline()
  useEffect(() => {
    if (!playing || (networkConnected && online)) return
    // A brief relay reconnect need not interrupt a healthy peer-to-peer stream.
    const timer = setTimeout(() => onPlayingChange(false), online ? 10000 : 0)
    return () => clearTimeout(timer)
  }, [playing, networkConnected, online, onPlayingChange])
  const live = playing && online
  return (
    <section className="device-camera-pane" aria-label="Device live view">
      {live ? (
        <LiveView client={client} device={device} connected={networkConnected} ignition={home.liveState?.ignition} onClose={close} />
      ) : (
        <div className="device-live-idle">
          <Camera size={40} className="text-zinc-500" aria-hidden="true" />
          <h1>Live view</h1>
          <p>
            {!home.connected
              ? 'Device not connected'
              : !online
                ? 'Connect this phone or browser to the internet to see live video.'
                : !networkConnected
                  ? 'Connect the device to the internet to see live video.'
                  : 'Cameras and driving display'}
          </p>
          <Button variant="primary" disabled={!home.connected || !online} onClick={networkConnected ? () => onPlayingChange(true) : () => onControls('network')}>
            {networkConnected ? 'Connect video' : 'Open network settings'}
          </Button>
        </div>
      )}
    </section>
  )
}
