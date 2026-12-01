export function gpsConnection(services: Record<string, Record<string, unknown>> | undefined, sampledAt?: number): 'good' | 'weak' | 'no-fix' | 'disconnected' {
  const receivers = [services?.gpsLocationExternal, services?.gpsLocation].filter((gps) => {
    if (gps?.connected !== true || typeof gps.sampleMonoTime !== 'number' || typeof sampledAt !== 'number') return false
    const age = sampledAt - gps.sampleMonoTime
    return age >= 0 && age < 2
  })
  const fixes = receivers.filter((gps) => gps?.hasFix === true)
  if (fixes.some((gps) => typeof gps?.horizontalAccuracy === 'number' && gps.horizontalAccuracy >= 0 && gps.horizontalAccuracy <= 10)) return 'good'
  if (fixes.length) return 'weak'
  return receivers.length ? 'no-fix' : 'disconnected'
}
