import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react'
import { RotateCw, Video } from 'lucide-react'
import { CommaModelOverlay } from './openpilot-overlay/index.tsx'
import { type InCarFrame } from './in-car-stream.ts'
import { DrivingIndicators } from './driving-indicators.tsx'
import './in-car.css'

type VideoFrameInfo = { width: number; height: number; camera: 'road' | 'wideRoad' | 'driver'; receivedAt: number }
type DisplayProps = {
  videoFrame?: VideoFrameInfo
  videoStatus?: string
  videoError?: boolean
  frame?: InCarFrame
  now?: number
  lastFrameAt?: RefObject<number>
  status: string
  canvasRef: RefObject<HTMLCanvasElement | null>
  onRetry: () => void
}

export function nextFreshnessDelayMs(current: number, telemetryAt: number | undefined, videoAt: number | undefined): number | undefined {
  const deadlines = [
    telemetryAt === undefined ? undefined : telemetryAt + 2500,
    videoAt === undefined ? undefined : videoAt + 1250,
    videoAt === undefined ? undefined : videoAt + 2500,
  ].filter((deadline): deadline is number => deadline !== undefined && deadline > current)
  if (!deadlines.length) return undefined
  return Math.max(1, Math.ceil(Math.min(...deadlines) - current))
}

export function InCarDisplay({ frame, now: suppliedNow, lastFrameAt, status, canvasRef, onRetry, videoFrame, videoStatus, videoError = false }: DisplayProps) {
  // Video pixels bypass React. Only update the UI when freshness changes;
  // telemetry still renders each state immediately for the driving overlay.
  const [freshnessNow, setFreshnessNow] = useState(0)
  const now = suppliedNow ?? Math.max(performance.now(), freshnessNow)
  const lastFrameAtRef = useRef(lastFrameAt)
  lastFrameAtRef.current = lastFrameAt
  const telemetryAt = frame?.requestedAt
  const hasVideoFrame = !!videoFrame
  const videoReceivedAt = videoFrame?.receivedAt
  useEffect(() => {
    const current = Math.max(performance.now(), freshnessNow)
    const videoAt = hasVideoFrame ? (lastFrameAtRef.current?.current ?? videoReceivedAt) : undefined
    const delay = nextFreshnessDelayMs(current, telemetryAt, videoAt)
    if (delay === undefined) return
    const timer = window.setTimeout(() => setFreshnessNow(performance.now()), delay)
    return () => window.clearTimeout(timer)
  }, [telemetryAt, hasVideoFrame, videoReceivedAt, freshnessNow])
  const fresh = !!frame && now - frame.requestedAt < 2500
  const services = fresh ? frame.state.services : undefined
  const ds = services?.deviceState
  const cs = services?.carState
  const ss = services?.selfdriveState
  const started = ds?.started === true
  const engaged = started && ss?.enabled === true
  const overriding = engaged && ss?.state === 'overriding'
  const stateName = !fresh || !ds || (started && !ss) ? 'unavailable' : !started ? 'parked' : overriding ? 'overriding' : engaged ? 'engaged' : 'disengaged'
  const videoAge = videoFrame ? now - (lastFrameAt?.current ?? videoFrame.receivedAt) : Infinity
  const hasImage = !!videoFrame && videoAge < 2500
  const imageWidth = videoFrame?.width
  const imageHeight = videoFrame?.height
  const camera = videoFrame?.camera ?? 'road'
  const sensor = (camera === 'road' ? services?.narrowRoadCameraState : services?.wideRoadCameraState)?.sensor
  const calibration = services?.extrinsicsCalibration
  const model = services?.modelV2
  const alert = fresh ? frame.state.alert : undefined
  const hasAlert = started && alert?.alertSize && alert.alertSize !== 'none'
  const criticalWheel = hasAlert && alert?.alertHudVisual === 'steerRequired'
  const buffering = videoAge >= 1250 || !fresh || !ds || (started && !ss && !hasAlert)

  return (
    <div className={`in-car in-car-${stateName} in-car-embedded`} aria-label="In-car display" style={{ '--image-ratio': (imageWidth ?? 16) / (imageHeight ?? 9) } as CSSProperties}>
      <section className="in-car-stage">
        <div className="in-car-road">
          <div className={`in-car-image ${camera === 'driver' ? 'in-car-driver-image' : ''}`} style={{ visibility: hasImage ? 'visible' : 'hidden' }}>
            <canvas ref={canvasRef} aria-label={`Live ${camera === 'wideRoad' ? 'wide' : camera} camera`} />
            {hasImage &&
            videoAge < 1250 &&
            camera !== 'driver' &&
            model &&
            calibration?.calStatus === 'calibrated' &&
            sensor &&
            calibration.rpyCalib.length === 3 &&
            (camera !== 'wideRoad' || calibration.wideFromDeviceEuler.length === 3) ? (
              <CommaModelOverlay
                camera={camera}
                width={imageWidth!}
                height={imageHeight!}
                model={model}
                calibration={{ ...calibration, height: calibration.height?.[0], sensor, deviceType: ds?.deviceType }}
                overriding={overriding}
                showPath={engaged}
              />
            ) : null}
          </div>
          <div className="in-car-camera-shade" />
          <DrivingIndicators showTorqueDot={false} state={stateName} steeringAngle={cs?.steeringAngleDeg} criticalWheel={!!criticalWheel} confidence={frame?.state.confidence} torque={frame?.state.torque} />
          {buffering ? (
            <div className={`in-car-buffering ${videoError ? 'is-error' : ''}`} role="status" aria-label="Buffering live view">
              <button type="button" aria-label="Reconnect live view" title={videoStatus || status || 'Buffering live view'} onClick={onRetry}>
                {videoError ? <RotateCw size={24} aria-hidden="true" /> : <Video size={24} aria-hidden="true" />}
              </button>
              <p>
                <strong>{videoError ? 'Video stopped' : 'Connecting camera'}</strong>
                {(videoStatus || status) && (videoStatus || status) !== 'Connecting camera' ? <small>{videoStatus || status}</small> : videoError ? <small>Tap to retry</small> : null}
              </p>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  )
}
