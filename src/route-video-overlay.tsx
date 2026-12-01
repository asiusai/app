import { CommaModelOverlay } from './openpilot-overlay/index.tsx'
import { DrivingIndicators } from './driving-indicators.tsx'
import { DriverMonitoringIcon } from './driver-monitoring.tsx'
import { SpeedDisplay } from './speed-display.tsx'
import type { RouteLogFrame } from './route-log.ts'
import './in-car.css'
export function RouteVideoOverlay({ frame, camera, width, height, telemetryLoaded = !!frame }: { frame?: RouteLogFrame; camera: 'road' | 'wideRoad' | 'driver'; width: number; height: number; telemetryLoaded?: boolean }) {
  const overlays = camera !== 'driver'
  const monitoring = frame?.monitoring?.activePolicy === 'vision' && typeof frame.monitoring.visionPolicyState?.faceDetected === 'boolean' ? frame.monitoring : undefined
  const sensor = camera === 'wideRoad' ? frame?.wideSensor : frame?.roadSensor
  const canOverlay = camera !== 'driver' && frame?.model && frame.calibration?.rpyCalib.length === 3 && sensor && (camera !== 'wideRoad' || frame.calibration.wideFromDeviceEuler.length === 3)
  return (
    <>
      {overlays && canOverlay ? (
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
      {telemetryLoaded && frame?.speed !== undefined ? (
        <div className="route-video-speed">
          <SpeedDisplay speed={Math.round(frame.speed)} cruise={frame.enabled && frame.cruise !== undefined ? Math.round(frame.cruise) : undefined} unit="km/h" />
        </div>
      ) : null}
      {telemetryLoaded && monitoring ? <DriverMonitoringIcon state={monitoring} className="route-driver-monitoring" /> : null}
      {overlays && frame?.alert ? (
        <span className={`route-video-alert${frame.alertSeverity === 'critical' ? ' route-video-alert-critical' : ''}`} role="status">
          {frame.alert}
        </span>
      ) : null}
    </>
  )
}
