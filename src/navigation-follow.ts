import type { Coordinates } from './navigation-api.ts'

export type DevicePosition = Coordinates & { heading?: number; speed?: number; sampleTime?: number; ageMs?: number }
const radians = Math.PI / 180

type MarkerPosition = DevicePosition & { heading: number }
const deltaAngle = (a: number, b: number) => ((b - a + 540) % 360) - 180
const predictionMs = 2500

// Predict display motion only. This never changes GPS or driving-control inputs.
export class NavigationMarkerMotion {
  private target?: MarkerPosition
  private receivedAt = 0
  private correction?: Coordinates & { heading: number }
  private speed = 0
  private route?: [number, number][]

  private predicted(now: number): MarkerPosition | undefined {
    if (!this.target) return undefined
    const target = this.target
    const age = Math.max(0, target.ageMs ?? 0)
    const elapsed = Math.min(predictionMs, age + Math.max(0, now - this.receivedAt)) / 1000
    const distance = Math.min(75, this.speed * elapsed)
    if (!distance) return { ...target }
    const projected = advanceOnRoute(target, this.route, distance)
    if (projected) return { ...target, ...projected }
    return {
      ...target,
      latitude: target.latitude + (Math.cos(target.heading * radians) * distance) / 111320,
      longitude: target.longitude + (Math.sin(target.heading * radians) * distance) / (111320 * Math.max(0.01, Math.cos(target.latitude * radians))),
    }
  }

  sample(now: number): MarkerPosition | undefined {
    const point = this.predicted(now)
    if (!point || !this.correction) return point
    const weight = Math.max(0, 1 - (now - this.receivedAt) / 250)
    return { ...point, latitude: point.latitude + this.correction.latitude * weight, longitude: point.longitude + this.correction.longitude * weight, heading: point.heading + this.correction.heading * weight }
  }

  moveTo(target: MarkerPosition, now: number, route?: [number, number][]) {
    this.route = route
    const previous = this.target
    if (target.sampleTime !== undefined && previous?.sampleTime !== undefined && target.sampleTime < previous.sampleTime) return undefined
    const sameFix = previous && (target.sampleTime !== undefined ? target.sampleTime === previous.sampleTime : target.latitude === previous.latitude && target.longitude === previous.longitude && target.heading === previous.heading)
    if (sameFix) {
      // A fresh stopped-car reading must stop prediction even between GPS fixes.
      if (target.speed !== undefined && target.speed < 0.3 && this.speed > 0) {
        this.target = { ...this.sample(now)!, speed: 0 }
        this.speed = 0
        this.correction = undefined
      }
      return undefined
    }
    const from = this.sample(now)
    const interval = now - this.receivedAt
    const distance = previous ? Math.hypot(deltaAngle(previous.longitude, target.longitude) * Math.cos(target.latitude * radians), target.latitude - previous.latitude) * 111320 : Infinity
    const sampleInterval = target.sampleTime !== undefined && previous?.sampleTime !== undefined ? target.sampleTime - previous.sampleTime : interval
    const inferredSpeed = sampleInterval > 100 && sampleInterval < 4000 && distance < 150 ? (distance / sampleInterval) * 1000 : 0
    this.speed = Math.max(0, Math.min(60, target.speed ?? inferredSpeed))
    this.target = target
    this.receivedAt = now
    const predicted = this.predicted(now)!
    this.correction =
      from && interval < 5000 && distance < 150
        ? {
            latitude: from.latitude - predicted.latitude,
            longitude: deltaAngle(predicted.longitude, from.longitude),
            heading: deltaAngle(predicted.heading, from.heading),
          }
        : undefined
    return this.correction ? 250 : 0
  }

  moving(now: number) {
    return !!this.target && ((!!this.correction && now < this.receivedAt + 250) || (this.speed > 0 && now < this.receivedAt + predictionMs - (this.target.ageMs ?? 0)))
  }

  reset() {
    this.target = this.correction = undefined
    this.speed = 0
  }
}

const geometryCache = new WeakMap<[number, number][], { lengths: number[]; renderLengths: number[]; total: number; index: number }>()
export function projectRoute(position: Coordinates, route: [number, number][]) {
  if (route.length < 2) return undefined
  let geometry = geometryCache.get(route)
  if (!geometry) {
    const lengths = [0],
      renderLengths = [0]
    const mercatorY = (latitude: number) => Math.log(Math.tan(Math.PI / 4 + (latitude * radians) / 2)) / radians
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1],
        b = route[i]
      renderLengths.push(renderLengths[i - 1] + Math.hypot(b[0] - a[0], mercatorY(b[1]) - mercatorY(a[1])))
      lengths.push(lengths[i - 1] + Math.hypot((b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * radians), b[1] - a[1]) * 111320)
    }
    geometry = { lengths, renderLengths, total: lengths.at(-1)!, index: -1 }
    geometryCache.set(route, geometry)
  }
  const scaleX = 111320 * Math.cos(position.latitude * radians)
  let best = Infinity,
    index = 0,
    fraction = 0
  const search = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const a = route[i],
        b = route[i + 1]
      const x = (a[0] - position.longitude) * scaleX,
        y = (a[1] - position.latitude) * 111320
      const dx = (b[0] - a[0]) * scaleX,
        dy = (b[1] - a[1]) * 111320
      const length = dx * dx + dy * dy
      if (length < 0.01) continue
      const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length))
      const distance = (x + t * dx) ** 2 + (y + t * dy) ** 2
      if (distance < best) {
        best = distance
        index = i
        fraction = t
      }
    }
  }
  if (geometry.index >= 0) search(Math.max(0, geometry.index - 12), Math.min(route.length - 1, geometry.index + 48))
  if (best > 40 ** 2) search(0, route.length - 1)
  geometry.index = index
  const along = geometry.lengths[index] + fraction * (geometry.lengths[index + 1] - geometry.lengths[index])
  const renderProgress = (geometry.renderLengths[index] + fraction * (geometry.renderLengths[index + 1] - geometry.renderLengths[index])) / Math.max(1e-12, geometry.renderLengths.at(-1)!)
  return { ...geometry, index, fraction, along, renderProgress, distance: Math.sqrt(best) }
}

function advanceOnRoute(position: MarkerPosition, route: [number, number][] | undefined, distance: number) {
  if (!route) return undefined
  const projection = projectRoute(position, route)
  if (!projection || projection.distance > 20) return undefined
  let index = projection.index
  const heading = bearingBetween({ longitude: route[index][0], latitude: route[index][1] }, { longitude: route[index + 1][0], latitude: route[index + 1][1] })
  if (Math.abs(deltaAngle(position.heading, heading)) > 60) return undefined
  const along = Math.min(projection.total, projection.along + distance)
  while (index < route.length - 2 && projection.lengths[index + 1] < along) index++
  const fraction = (along - projection.lengths[index]) / Math.max(0.01, projection.lengths[index + 1] - projection.lengths[index])
  const a = route[index],
    b = route[index + 1]
  return { latitude: a[1] + (b[1] - a[1]) * fraction, longitude: a[0] + (b[0] - a[0]) * fraction, heading: bearingBetween({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] }) }
}

export function bearingBetween(a: Coordinates, b: Coordinates) {
  const delta = (b.longitude - a.longitude) * radians
  const y = Math.sin(delta) * Math.cos(b.latitude * radians)
  const x = Math.cos(a.latitude * radians) * Math.sin(b.latitude * radians) - Math.sin(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.cos(delta)
  return (Math.atan2(y, x) / radians + 360) % 360
}

// Trim only near the route. An off-route GPS fix must not invent a road segment.
export function routeAhead(position: Coordinates | undefined, route: [number, number][] | undefined) {
  if (!position || !route || route.length < 2) return { coordinates: route, heading: undefined }
  const scaleX = 111320 * Math.cos(position.latitude * radians)
  const scaleY = 111320
  let best = Infinity
  let segment = 0
  let fraction = 0
  for (let i = 0; i < route.length - 1; i++) {
    const [a, b] = [route[i], route[i + 1]]
    const x = (a[0] - position.longitude) * scaleX
    const y = (a[1] - position.latitude) * scaleY
    const dx = (b[0] - a[0]) * scaleX
    const dy = (b[1] - a[1]) * scaleY
    const length = dx * dx + dy * dy
    if (length < 0.01) continue
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length))
    const distance = (x + t * dx) ** 2 + (y + t * dy) ** 2
    if (distance < best) {
      best = distance
      segment = i
      fraction = t
    }
  }
  if (best > 60 ** 2) return { coordinates: route, heading: undefined }
  const [a, b] = [route[segment], route[segment + 1]]
  const point: [number, number] = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]
  return {
    coordinates: [point, ...route.slice(segment + 1)],
    heading: bearingBetween({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] }),
  }
}
