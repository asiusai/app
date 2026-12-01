import type { CSSProperties } from 'react'

export type DrivingState = 'unavailable' | 'parked' | 'disengaged' | 'engaged' | 'overriding'
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value))

export function DrivingIndicators({
  state,
  steeringAngle,
  criticalWheel = false,
  confidence: rawConfidence,
  torque: rawTorque,
  showWheel = true,
  showTorqueDot = true,
  showConfidence = true,
}: {
  state: DrivingState
  steeringAngle?: number
  criticalWheel?: boolean
  confidence?: number | null
  torque?: number | null
  showWheel?: boolean
  showTorqueDot?: boolean
  showConfidence?: boolean
}) {
  const engaged = state === 'engaged' || state === 'overriding'
  const confidence = engaged && rawConfidence != null && Number.isFinite(rawConfidence) ? clamp(rawConfidence) : null
  const confidenceZone = confidence === null ? 'off' : state === 'overriding' ? 'override' : confidence > 0.5 ? 'green' : confidence > 0.2 ? 'orange' : 'red'
  const torque = engaged && rawTorque != null && Number.isFinite(rawTorque) ? clamp(rawTorque, -1, 1) : null
  return (
    <>
      {showWheel && (engaged || criticalWheel) ? (
        <div className="in-car-engagement" aria-label={`Openpilot ${state}`}>
          <img src={`/in-car/${criticalWheel ? 'wheel_critical' : 'wheel'}.png`} style={{ transform: `rotate(${-Number(steeringAngle ?? 0)}deg)` }} alt="" />
          {criticalWheel ? <img className="in-car-exclamation" src="/in-car/exclamation_point.png" alt="Take control" /> : null}
        </div>
      ) : null}
      {torque !== null ? (
        <svg className="in-car-torque" viewBox="0 0 300 64" aria-label="Steering torque">
          <title>Steering torque</title>
          {showTorqueDot && Math.abs(torque) < 0.5 ? <circle cx="150" cy="26" r="12" fill="#909090" /> : null}
          {Math.abs(torque) > 0.01 ? (
            <path
              d={`M 150 26 Q ${150 + torque * 65} 26 ${150 + torque * 130} ${26 + torque * torque * 7}`}
              fill="none"
              stroke={Math.abs(torque) > 0.75 ? '#ff7300' : '#ffffffcc'}
              strokeWidth={22 + clamp((Math.abs(torque) - 0.5) * 2) * 42}
              strokeLinecap="round"
            />
          ) : null}
        </svg>
      ) : null}
      {showConfidence ? (
        <aside className="in-car-confidence" aria-label={confidence === null ? 'Confidence unavailable' : `Driving confidence ${Math.round(confidence * 100)}%`}>
          <span className={`in-car-ball in-car-ball-${confidenceZone}`} style={{ '--confidence': confidence ?? -0.5 } as CSSProperties} />
        </aside>
      ) : null}
    </>
  )
}
