const statuses: Record<string, string> = {
  uncalibrated: 'Calibrating',
  calibrated: 'Calibrated',
  invalid: 'Invalid calibration',
  recalibrating: 'Recalibrating',
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function angle(value: unknown): string {
  if (!finite(value)) return '—'
  const degrees = value * 180 / Math.PI
  return `${Math.abs(degrees) < 0.05 ? '0.0' : degrees.toFixed(1)}°`
}

export function CalibrationDetails({ data, savedData, connected, fresh, receivedAt }: { data: unknown; savedData?: unknown; connected: boolean; fresh: boolean; receivedAt?: number }) {
  const [, setExpiredAt] = useState<number>()
  const remaining = receivedAt === undefined ? 0 : receivedAt + 5000 - Date.now()
  useEffect(() => {
    if (!connected || !fresh || receivedAt === undefined) return
    const timeout = setTimeout(() => setExpiredAt(receivedAt), Math.max(0, receivedAt + 5000 - Date.now()))
    return () => clearTimeout(timeout)
  }, [connected, fresh, receivedAt])
  const current = fresh && (receivedAt === undefined || remaining > 0)
  const selected = data ?? savedData
  const calibration = current && connected && selected && typeof selected === 'object' && !Array.isArray(selected) ? selected as Record<string, unknown> : undefined
  const status = typeof calibration?.calStatus === 'string' && Object.hasOwn(statuses, calibration.calStatus) ? calibration.calStatus : ''
  const label = statuses[status] ?? 'Unavailable'
  const progress = calibration?.calPerc
  const showProgress = (status === 'uncalibrated' || status === 'recalibrating') && finite(progress) && progress >= 0 && progress <= 100
  const angles = Array.isArray(calibration?.rpyCalib) && calibration.rpyCalib.length === 3 ? calibration.rpyCalib : []
  const height = Array.isArray(calibration?.height) ? calibration.height[0] : undefined
  const unavailable = !connected ? 'Connect to the device to see calibration details.'
    : !current ? 'Waiting for current device data.' : 'No calibration data is available from the device yet.'

  return (
    <section aria-labelledby="calibration-title" className="rounded-xl border border-white/[0.08] p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="calibration-title" className="text-[0.95rem] font-medium">Calibration</h2>
        <span className={`text-sm ${status === 'invalid' ? 'text-red-400' : 'text-zinc-400'}`}>{label}{showProgress ? ` · ${Math.round(progress)}%` : ''}</span>
      </div>
      {calibration ? (
        <>
          {showProgress ? <progress aria-label="Calibration progress" className="mt-3 h-1 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-zinc-800 [&::-webkit-progress-value]:bg-blue-400 [&::-moz-progress-bar]:bg-blue-400" value={progress} max={100} /> : null}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            {[['Roll', angle(angles[0])], ['Pitch', angle(angles[1])], ['Yaw', angle(angles[2])], ['Height', finite(height) && height > 0 ? `${height.toFixed(2)} m` : '—']].map(([name, value]) => (
              <div key={name}><dt className="text-xs text-zinc-500">{name}</dt><dd className="mt-1 text-sm tabular-nums text-zinc-200">{value}</dd></div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-zinc-500">{data == null ? 'Last calibration saved on the device.' : 'Mounting angles and height estimated by openpilot.'}{status === 'invalid' ? ' Check the device mount before resetting calibration.' : ''}</p>
        </>
      ) : <p className="mt-3 text-sm text-zinc-500">{unavailable}</p>}
    </section>
  )
}
import { useEffect, useState } from 'react'
