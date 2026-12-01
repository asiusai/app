import type { RoutePreview } from './navigation-api.ts'
import { bearingBetween, type DevicePosition } from './navigation-follow.ts'

// An annotation belongs to a route segment, not an arbitrary nearby GPS fix.
// Do not carry a limit onto another road or guess missing provider data.
export function roadSpeedLimit(position: DevicePosition | undefined, route: RoutePreview | undefined, metric: boolean): number | undefined {
  if (!position || !route) return
  const points = route.geometry.coordinates
  const limits = route.legs?.flatMap((leg) => leg.annotation?.maxspeed ?? [])
  if (!limits || limits.length !== points.length - 1) return
  const scaleX = 111320 * Math.cos((position.latitude * Math.PI) / 180)
  const candidates: { distance: number; speed?: number }[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const [a, b] = [points[index], points[index + 1]]
    const x = (a[0] - position.longitude) * scaleX,
      y = (a[1] - position.latitude) * 111320
    const dx = (b[0] - a[0]) * scaleX,
      dy = (b[1] - a[1]) * 111320
    const length = dx * dx + dy * dy
    if (length < 0.01) continue
    if (position.heading !== undefined) {
      const heading = bearingBetween({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] })
      if (Math.abs(((heading - position.heading + 540) % 360) - 180) > 60) continue
    }
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length))
    const distance = Math.hypot(x + t * dx, y + t * dy)
    if (distance > 20) continue
    const limit = limits[index]
    const known = !limit.unknown && !limit.none && limit.speed && limit.unit
    const kph = known ? limit.speed! * (limit.unit === 'mph' ? 1.609344 : 1) : undefined
    candidates.push({ distance, speed: kph === undefined ? undefined : Math.round(kph / (metric ? 1 : 1.609344)) })
  }
  candidates.sort((a, b) => a.distance - b.distance)
  const closest = candidates[0]
  if (!closest || candidates.some((candidate) => candidate.distance < closest.distance + 5 && candidate.speed !== closest.speed)) return
  return closest.speed
}
