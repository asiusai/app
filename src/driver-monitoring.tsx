import { useEffect, useState } from 'react'
import { InCarState } from './in-car-stream.ts'
import { headRotation, unwrapRotation } from './in-car-hud.ts'
import './driver-monitoring.css'

type MonitoringState = InCarState['services']['driverMonitoringState']

export function DriverMonitoringIcon({ state, className = '', showEmpty = false }: { state: MonitoringState; className?: string; showEmpty?: boolean }) {
  const vision = state?.activePolicy === 'vision' ? state.visionPolicyState : undefined
  const rotation = headRotation(vision?.pose?.pitch ?? 0, vision?.pose?.yaw ?? 0, !!state?.isRHD)
  const [angle, setAngle] = useState(rotation)
  useEffect(() => setAngle((previous) => unwrapRotation(previous, rotation)), [rotation])
  if (!vision && !showEmpty) return null
  const critical = state?.alertLevel === 'three'
  const distracted = critical || state?.alertLevel === 'one' || state?.alertLevel === 'two'
  const label = !vision ? 'Driver monitoring unavailable' : critical ? 'Disengage immediately' : distracted ? 'Pay attention' : !vision.faceDetected ? 'Face not detected' : 'Driver attentive'
  return (
    <div className={`driver-monitoring-icon active ${critical ? 'critical' : distracted ? 'distracted' : ''} ${className}`} title={label} aria-label={label}>
      <img src="/in-car/dm_background.png" alt="" />
      {vision?.faceDetected ? (
        <>
          <img src="/in-car/dm_person.png" alt="" />
          <span className="driver-monitoring-cone" style={{ transform: `rotate(${angle}deg)` }} />
        </>
      ) : null}
    </div>
  )
}

// Home receives monitoring through the same fresh snapshot as speed and ignition.
export function HomeDriverMonitoring({ state, active }: { state: unknown; active: boolean }) {
  const parsed = InCarState.shape.services.shape.driverMonitoringState.safeParse(state)
  if (!active || !parsed.success) return null
  return <DriverMonitoringIcon state={parsed.data} className="home-driver-monitoring" />
}
