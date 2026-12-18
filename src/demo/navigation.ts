import { gzipSync } from 'fflate'
import { Coordinates, RoutePreview, type Destination } from '../navigation-api.ts'
import { bearingBetween } from '../navigation-follow.ts'
import { publicMapboxFetch } from '../mapbox.ts'

type Packed = { revision: string; bytes: Uint8Array }
/** A recorded GPS fix of the demo drive. */
export type DemoFix = Coordinates & { speed: number; bearingDeg: number; horizontalAccuracy: number }
type Preview = Packed & { destination: Destination; origin: Coordinates; routes: RoutePreview[]; expires: number }
export type DemoMapRequest = (path: string, params: Record<string, string>, signal: AbortSignal) => Promise<Response>
const pack = async (value: unknown): Promise<Packed> => {
  const raw = new TextEncoder().encode(JSON.stringify(value))
  if (raw.length > 8388608) throw new Error('Route is too large')
  const bytes = gzipSync(raw)
  if (bytes.length > 8388608) throw new Error('Route is too large')
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return { bytes, revision: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') }
}

/** Device-owned navigation, including the same bounded route transfers as a real device. */
export class DemoNavigation {
  position: Coordinates
  destination?: Destination
  // Places near the demo drive in Tartu.
  recent: Destination[] = [
    { name: 'Tartu Town Hall Square', address: 'Raekoja plats, Tartu', latitude: 58.3804, longitude: 26.7224 },
    { name: 'Tartu Railway Station', address: 'Vaksali 6, Tartu', latitude: 58.3726, longitude: 26.7071 },
    { name: 'Estonian National Museum', address: 'Muuseumi tee 2, Tartu', latitude: 58.3957, longitude: 26.7491 },
  ]
  private previews = new Map<string, Preview>()
  private active?: Packed & { route: RoutePreview; origin: Coordinates; distances: number[]; travelled: number }
  private lastTick: number
  private generation = 0
  private request?: AbortController
  constructor(
    private fetchMap: DemoMapRequest = publicMapboxFetch,
    private clock = () => performance.now(),
    start: Coordinates = { latitude: 58.364145, longitude: 26.740504 },
  ) {
    this.lastTick = clock()
    this.position = { latitude: start.latitude, longitude: start.longitude }
  }

  private async routes(destination: Coordinates, signal: AbortSignal) {
    const origin = { ...this.position }
    const response = await this.fetchMap(
      `directions/v5/mapbox/driving-traffic/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`,
      { geometries: 'geojson', overview: 'full', steps: 'true', banner_instructions: 'true', alternatives: 'true', annotations: 'maxspeed' },
      signal,
    )
    const body = await response.json()
    if (!Array.isArray(body.routes) || !body.routes.length) throw new Error('No driving route found for this destination.')
    return { origin, routes: body.routes.slice(0, 3).map((route: unknown) => RoutePreview.parse(route)) as RoutePreview[] }
  }
  async search(params: { query: string; session: string; latitude?: number; longitude?: number; language?: string }) {
    const proximity = params.latitude !== undefined && params.longitude !== undefined ? params : this.position
    return (
      await this.fetchMap(
        'search/searchbox/v1/suggest',
        { q: params.query, session_token: params.session, limit: '6', language: params.language ?? 'en', proximity: `${proximity.longitude},${proximity.latitude}` },
        AbortSignal.timeout(12000),
      )
    ).json()
  }
  async retrieve(params: { mapboxId: string; session: string }) {
    const body = await (await this.fetchMap(`search/searchbox/v1/retrieve/${encodeURIComponent(params.mapboxId)}`, { session_token: params.session }, AbortSignal.timeout(12000))).json()
    const [longitude, latitude] = body.features?.[0]?.geometry?.coordinates ?? []
    return Coordinates.parse({ latitude, longitude })
  }
  async preview(destination: Destination) {
    const { origin, routes } = await this.routes(destination, AbortSignal.timeout(12000))
    const packed = await pack({ routes })
    for (const [key, preview] of this.previews) if (preview.expires <= this.clock()) this.previews.delete(key)
    this.previews.delete(packed.revision)
    if (this.previews.size >= 4) this.previews.delete(this.previews.keys().next().value!)
    this.previews.set(packed.revision, { ...packed, origin, destination, routes, expires: this.clock() + 300000 })
    return { revision: packed.revision, origin, lastKnown: false }
  }
  async navigate(destination: Destination & { previewRevision?: string; routeIndex?: number }) {
    const request = ++this.generation
    this.request?.abort()
    const abort = new AbortController()
    this.request = abort
    let route: RoutePreview
    let origin: Coordinates
    if (destination.previewRevision !== undefined || destination.routeIndex !== undefined) {
      const preview = this.previews.get(destination.previewRevision ?? '')
      if (
        !preview ||
        preview.expires <= this.clock() ||
        destination.routeIndex === undefined ||
        !preview.routes[destination.routeIndex] ||
        preview.destination.latitude !== destination.latitude ||
        preview.destination.longitude !== destination.longitude
      )
        throw new Error('Route preview expired or changed. Select the destination again.')
      // Recalculate after movement instead of starting guidance from a remote preview origin.
      if (Math.hypot(this.position.latitude - preview.origin.latitude, (this.position.longitude - preview.origin.longitude) * Math.cos((this.position.latitude * Math.PI) / 180)) * 111320 > 100)
        throw new Error('The demo moved. Request a new route preview.')
      route = preview.routes[destination.routeIndex]
      origin = preview.origin
    } else {
      const result = await this.routes(destination, abort.signal)
      route = result.routes[0]
      origin = result.origin
    }
    const packed = await pack(route)
    if (request !== this.generation || abort.signal.aborted) throw new Error('Navigation request cancelled')
    const distances = [0]
    for (let i = 1; i < route.geometry.coordinates.length; i++) {
      const [a, b] = [route.geometry.coordinates[i - 1], route.geometry.coordinates[i]]
      distances.push(distances[i - 1] + Math.hypot((b[0] - a[0]) * Math.cos(((a[1] + b[1]) * Math.PI) / 360), b[1] - a[1]) * 111320)
    }
    this.destination = { latitude: destination.latitude, longitude: destination.longitude, name: destination.name, address: destination.address }
    this.recent = [this.destination, ...this.recent.filter((place) => place.latitude !== destination.latitude || place.longitude !== destination.longitude)].slice(0, 20)
    this.active = { ...packed, route, origin, distances, travelled: 0 }
    this.lastTick = this.clock()
    this.tick(false)
  }
  stop() {
    ++this.generation
    this.request?.abort()
    this.active = undefined
    this.destination = undefined
  }
  reset() {
    this.stop()
    this.previews.clear()
  }
  state() {
    return this.active ? { status: 'ready' as const, destination: this.destination, revision: this.active.revision, origin: this.active.origin, lastKnown: false, compressedBytes: this.active.bytes.length } : { status: 'idle' as const }
  }
  chunk(revision: string, offset = 0, preview = false) {
    const value = preview ? this.previews.get(revision) : this.active
    if (!value || value.revision !== revision || ('expires' in value && value.expires <= this.clock())) throw new Error('Route revision is unavailable')
    if (offset % 3072 || offset < 0 || offset >= value.bytes.length) throw new Error('Invalid route offset')
    const bytes = value.bytes.subarray(offset, offset + 3072)
    return { revision, offset, total: value.bytes.length, chunk: btoa(String.fromCharCode(...bytes)), nextOffset: offset + bytes.length, done: offset + bytes.length === value.bytes.length }
  }
  /** Without a route, the device is where the demo drive was at this moment (`recorded`). */
  tick(driving: boolean, recorded?: DemoFix) {
    const now = this.clock(),
      elapsed = Math.max(0, (now - this.lastTick) / 1000)
    this.lastTick = now
    const active = this.active
    if (!active) {
      if (recorded) this.position = { latitude: recorded.latitude, longitude: recorded.longitude }
      return { gps: { ...(recorded ?? {}), ...this.position, speed: driving ? (recorded?.speed ?? 0) : 0 }, instruction: undefined }
    }
    const { route, distances } = active
    const length = distances.at(-1)!
    if (driving) active.travelled = Math.min(length, active.travelled + elapsed * 12)
    const travelled = active.travelled
    const index = Math.max(1, distances.findIndex((distance) => distance > travelled) < 0 ? distances.length - 1 : distances.findIndex((distance) => distance > travelled))
    const [a, b] = [route.geometry.coordinates[index - 1], route.geometry.coordinates[index]]
    const fraction = Math.max(0, Math.min(1, (travelled - distances[index - 1]) / Math.max(0.01, distances[index] - distances[index - 1])))
    this.position = { longitude: a[0] + (b[0] - a[0]) * fraction, latitude: a[1] + (b[1] - a[1]) * fraction }
    const progress = length ? travelled / length : 1
    const steps = route.legs?.flatMap((leg) => leg.steps) ?? []
    let next = 0,
      maneuverDistance = 0
    for (; next < steps.length - 1; next++) {
      maneuverDistance += steps[next].distance
      if (maneuverDistance > progress * route.distance) {
        next++
        break
      }
    }
    const step = steps[next]
    const remaining = Math.max(0, maneuverDistance - progress * route.distance)
    const banners = steps[Math.max(0, next - 1)]?.bannerInstructions ?? []
    const banner = ([...banners].reverse().find((item) => remaining < item.distanceAlongGeometry) ?? banners[0])?.primary
    return {
      gps: { ...this.position, bearingDeg: bearingBetween({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] }), speed: driving && progress < 1 ? 12 : 0 },
      instruction: driving
        ? {
            maneuverPrimaryText: progress >= 1 ? 'You have arrived' : banner?.text || step?.maneuver.instruction || 'Continue to destination',
            maneuverType: progress >= 1 ? 'arrive' : banner?.type || step?.maneuver.type || 'continue',
            maneuverModifier: banner?.modifier || step?.maneuver.modifier,
            maneuverDistance: remaining,
            distanceRemaining: route.distance * (1 - progress),
            timeRemaining: route.duration * (1 - progress),
          }
        : undefined,
    }
  }
}
