import type { RoutePreview } from './navigation-api.ts'
import { bearingBetween, type DevicePosition } from './navigation-follow.ts'

type Limits = NonNullable<NonNullable<RoutePreview['legs']>[number]['annotation']>['maxspeed']
type LimitSnapshot = { speed?: number; unit?: 'km/h' | 'mph'; unknown?: boolean; none?: boolean }
type CachedLimits = {
  present: boolean
  arrays: (Limits | undefined)[]
  lengths: number[]
  values: LimitSnapshot[]
  flat: NonNullable<Limits> | undefined
}
// Keep one flattened array per route, but validate its small scalar snapshot because
// callers and tests can update the route annotations in place.
const flattened = new WeakMap<RoutePreview, CachedLimits>()
const routeLimits = (route: RoutePreview) => {
  const legs = route.legs ?? []
  const cached = flattened.get(route)
  if (cached && cached.present === (route.legs !== undefined) && cached.arrays.length === legs.length) {
    let valueIndex = 0
    let same = true
    for (let index = 0; index < legs.length && same; index++) {
      const current = legs[index].annotation?.maxspeed
      if (current !== cached.arrays[index] || (current?.length ?? 0) !== cached.lengths[index]) {
        same = false
        break
      }
      for (const limit of current ?? []) {
        const snapshot = cached.values[valueIndex++]
        if (limit.speed !== snapshot.speed || limit.unit !== snapshot.unit || limit.unknown !== snapshot.unknown || limit.none !== snapshot.none) {
          same = false
          break
        }
      }
    }
    if (same) return cached.flat
  }
  const flat = route.legs?.flatMap((leg) => leg.annotation?.maxspeed ?? [])
  const arrays = legs.map((leg) => leg.annotation?.maxspeed)
  const lengths = arrays.map((array) => array?.length ?? 0)
  const values = flat?.map(({ speed, unit, unknown, none }) => ({ speed, unit, unknown, none })) ?? []
  flattened.set(route, { present: route.legs !== undefined, arrays, lengths, values, flat })
  return flat
}

// An annotation belongs to a route segment, not an arbitrary nearby GPS fix.
// Do not carry a limit onto another road or guess missing provider data.
export function roadSpeedLimit(position: DevicePosition | undefined, route: RoutePreview | undefined, metric: boolean): number | undefined {
  if (!position || !route) return
  const points = route.geometry.coordinates
  const limits = routeLimits(route)
  if (!limits || limits.length !== points.length - 1) return
  const scaleX = 111320 * Math.cos((position.latitude * Math.PI) / 180)
  const candidates: { distance: number; speed?: number }[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index],
      b = points[index + 1]
    const x = (a[0] - position.longitude) * scaleX,
      y = (a[1] - position.latitude) * 111320
    const dx = (b[0] - a[0]) * scaleX,
      dy = (b[1] - a[1]) * 111320
    const length = dx * dx + dy * dy
    if (length < 0.01) continue
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length))
    const ox = x + t * dx,
      oy = y + t * dy
    // Reject far segments (over 20 m) before the trigonometry of the heading check.
    const squared = ox * ox + oy * oy
    if (squared > 400) continue
    if (position.heading !== undefined) {
      const heading = bearingBetween({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] })
      if (Math.abs(((heading - position.heading + 540) % 360) - 180) > 60) continue
    }
    const distance = Math.sqrt(squared)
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
