import { CommaModelOverlay } from './openpilot-overlay/index.tsx'
import { DrivingIndicators } from './driving-indicators.tsx'
import { DriverMonitoringIcon } from './driver-monitoring.tsx'
import { DriverToggle, DrivingAlert, SpeedReadout, type DrivingTone } from './driving-hud.tsx'
import type { RouteLogFrame } from './route-log.ts'
import { memo } from 'react'
import './in-car.css'

const KM_PER_MILE = 1.609344

/** Border tone at the playhead: recorded alerts first, then engagement. */
export const routeDrivingTone = (frame?: RouteLogFrame): DrivingTone | undefined => (frame?.alert ? (frame.alertSeverity === 'critical' ? 'error' : 'warning') : frame?.enabled ? 'engaged' : undefined)

// Recorded driving state in the Home style: speed upper left, monitoring upper right, alerts between.
// Playback and clip export share it.
function sameFrame(a?: RouteLogFrame, b?: RouteLogFrame) {
  if (a === b) return true
  if (!a || !b) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  keys.delete('time')
  for (const key of keys) {
    if (a[key as keyof RouteLogFrame] !== b[key as keyof RouteLogFrame]) return false
  }
  return true
}

export const RouteVideoOverlay = memo(function RouteVideoOverlay({
  frame,
  camera,
  width,
  height,
  telemetryLoaded = !!frame,
  roadGraphics = true,
  driverCamera,
}: {
  frame?: RouteLogFrame
  camera: 'road' | 'wideRoad' | 'driver'
  width: number
  height: number
  telemetryLoaded?: boolean
  /** Lane lines, path, and torque. Off while the map is the main view. */
  roadGraphics?: boolean
  /** The monitoring icon shows the cabin video, and taps back to the previous camera. */
  driverCamera?: { active: boolean; onToggle: () => void }
}) {
  const overlays = roadGraphics && camera !== 'driver'
  const monitoring = frame?.monitoring?.activePolicy === 'vision' && typeof frame.monitoring.visionPolicyState?.faceDetected === 'boolean' ? frame.monitoring : undefined
  const sensor = camera === 'wideRoad' ? frame?.wideSensor : frame?.roadSensor
  const canOverlay = overlays && frame?.model && frame.calibration?.rpyCalib.length === 3 && sensor && (camera !== 'wideRoad' || frame.calibration.wideFromDeviceEuler.length === 3)
  const metric = frame?.metric !== false
  const unit = metric ? 'km/h' : 'mph'
  const speed = (value: number) => Math.round(metric ? value : value / KM_PER_MILE)
  const [title = '', ...detail] = frame?.alert?.split('\n') ?? []
  return (
    <>
      {canOverlay ? (
        <CommaModelOverlay
          camera={camera as 'road' | 'wideRoad'}
          width={width}
          height={height}
          model={frame!.model!}
          calibration={{ ...frame!.calibration!, sensor: sensor! }}
          overriding={frame?.overriding}
          showPath={frame?.enabled === true}
        />
      ) : null}
      {overlays && telemetryLoaded ? (
        <div className="in-car-embedded route-driving-indicators">
          <DrivingIndicators
            showWheel={false}
            showTorqueDot={false}
            showConfidence={false}
            state={frame?.enabled === undefined ? 'unavailable' : frame.enabled ? (frame.overriding ? 'overriding' : 'engaged') : 'disengaged'}
            steeringAngle={frame?.steeringAngle}
            torque={frame?.torque}
            confidence={frame?.confidence}
            criticalWheel={frame?.criticalWheel}
          />
        </div>
      ) : null}
      <div className="route-hud" aria-label="Recorded driving status">
        {telemetryLoaded && frame?.speed !== undefined ? <SpeedReadout speed={speed(frame.speed)} unit={unit} cruise={frame.enabled && frame.cruise !== undefined ? speed(frame.cruise) : undefined} /> : null}
        {frame?.alert ? (
          <div className="route-stage-alert">
            <DrivingAlert notice={{ id: 'recorded-alert', label: title, detail: detail.join(' '), tone: frame.alertSeverity === 'critical' ? 'error' : 'warning' }} />
          </div>
        ) : null}
        {telemetryLoaded && monitoring ? (
          <div className="route-hud-side">
            {driverCamera ? (
              <DriverToggle state={monitoring} active={driverCamera.active} label={driverCamera.active ? 'Show the previous camera' : 'Show cabin camera'} className="route-driver-monitoring" onClick={driverCamera.onToggle} />
            ) : (
              <DriverMonitoringIcon state={monitoring} className="route-driver-monitoring" />
            )}
          </div>
        ) : null}
      </div>
    </>
  )
}, (previous, next) =>
  previous.camera === next.camera &&
  previous.width === next.width &&
  previous.height === next.height &&
  previous.telemetryLoaded === next.telemetryLoaded &&
  previous.roadGraphics === next.roadGraphics &&
  previous.driverCamera?.active === next.driverCamera?.active &&
  previous.driverCamera?.onToggle === next.driverCamera?.onToggle &&
  sameFrame(previous.frame, next.frame),
)
