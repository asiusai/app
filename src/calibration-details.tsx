import { type ReactNode, useEffect, useState } from 'react'

const statuses: Record<string, string> = {
  uncalibrated: 'Calibrating',
  calibrated: 'Calibrated',
  invalid: 'Invalid calibration',
  recalibrating: 'Recalibrating',
}

// Badge tone per status: green when calibrated, red when invalid, blue (information) while calibrating.
const tones: Record<string, string> = {
  uncalibrated: 'is-info',
  calibrated: 'is-ok',
  invalid: 'is-error',
  recalibrating: 'is-info',
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function angle(value: unknown): string {
  if (!finite(value)) return '—'
  const degrees = (value * 180) / Math.PI
  return `${Math.abs(degrees) < 0.05 ? '0.0' : degrees.toFixed(1)}°`
}

export function CalibrationDetails({ data, savedData, connected, fresh, receivedAt, action }: { data: unknown; savedData?: unknown; connected: boolean; fresh: boolean; receivedAt?: number; action?: ReactNode }) {
  const [, setExpiredAt] = useState<number>()
  const remaining = receivedAt === undefined ? 0 : receivedAt + 5000 - Date.now()
  useEffect(() => {
    if (!connected || !fresh || receivedAt === undefined) return
    const timeout = setTimeout(() => setExpiredAt(receivedAt), Math.max(0, receivedAt + 5000 - Date.now()))
    return () => clearTimeout(timeout)
  }, [connected, fresh, receivedAt])
  const current = fresh && (receivedAt === undefined || remaining > 0)
  const selected = data ?? savedData
  const calibration = current && connected && selected && typeof selected === 'object' && !Array.isArray(selected) ? (selected as Record<string, unknown>) : undefined
  const status = typeof calibration?.calStatus === 'string' && Object.hasOwn(statuses, calibration.calStatus) ? calibration.calStatus : ''
  const label = statuses[status] ?? 'Unavailable'
  const progress = calibration?.calPerc
  const showProgress = (status === 'uncalibrated' || status === 'recalibrating') && finite(progress) && progress >= 0 && progress <= 100
  const angles = Array.isArray(calibration?.rpyCalib) && calibration.rpyCalib.length === 3 ? calibration.rpyCalib : []
  const height = Array.isArray(calibration?.height) ? calibration.height[0] : undefined
  const unavailable = !connected ? 'Connect to the device to see calibration details.' : !current ? 'Waiting for current device data.' : 'No calibration data is available from the device yet.'

  return (
    <section aria-labelledby="calibration-title" className="app-card">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h2 id="calibration-title" className="app-row-label">
          Calibration
        </h2>
        <span className={`app-badge ${tones[status] ?? ''}`.trim()}>
          {label}
          {showProgress ? ` · ${Math.round(progress)}%` : ''}
        </span>
      </div>
      {calibration ? (
        <>
          {showProgress ? (
            <progress
              aria-label="Calibration progress"
              className="h-1.5 w-full appearance-none overflow-hidden rounded-full bg-(--sheet-raised) [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-(--sheet-blue) [&::-webkit-progress-bar]:bg-(--sheet-raised) [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-(--sheet-blue)"
              value={progress}
              max={100}
            />
          ) : null}
          <dl className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-4">
            {[
              ['Roll', angle(angles[0])],
              ['Pitch', angle(angles[1])],
              ['Yaw', angle(angles[2])],
              ['Height', finite(height) && height > 0 ? `${height.toFixed(2)} m` : '—'],
            ].map(([name, value]) => (
              <div key={name} className="grid min-w-0 gap-0.5 rounded-xl bg-(--sheet-raised) px-3 py-2.5">
                <dt className="text-xs font-medium text-(--sheet-muted)">{name}</dt>
                <dd className="truncate text-base font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="settings-hint">
            {data == null ? 'Last calibration saved on the device.' : 'Mounting angles and height estimated by openpilot.'}
            {status === 'invalid' ? ' Check the device mount before resetting calibration.' : ''}
          </p>
        </>
      ) : (
        <p className="text-sm text-(--sheet-muted)">{unavailable}</p>
      )}
      {action}
    </section>
  )
}
