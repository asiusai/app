import { serverUrls } from './server-urls.ts'
import { z } from 'zod'
import { NavDestination } from './openpilot-methods.ts'
import type { AppClient } from './app-client.ts'
import type { DevicePosition } from './navigation-follow.ts'

export const Coordinates = z.object({ latitude: z.number().finite().min(-85).max(85), longitude: z.number().finite().min(-180).max(180) })
export type Coordinates = z.infer<typeof Coordinates>
export const NavigationInstruction = z.object({
  maneuverPrimaryText: z.string(),
  maneuverSecondaryText: z.string().optional(),
  maneuverType: z.string().optional(),
  maneuverModifier: z.string().optional(),
  maneuverDistance: z.number().finite().nonnegative(),
  distanceRemaining: z.number().finite().nonnegative(),
  timeRemaining: z.number().finite().nonnegative(),
})
export type NavigationInstruction = z.infer<typeof NavigationInstruction>
export const Destination = NavDestination
export type Destination = z.infer<typeof Destination>
const Suggestion = z.object({ mapbox_id: z.string(), name: z.string(), place_formatted: z.string().optional(), full_address: z.string().optional() })
export type Suggestion = z.infer<typeof Suggestion>
const RouteStep = z.object({
  distance: z.number().nonnegative(),
  duration: z.number().nonnegative(),
  maneuver: z.object({ instruction: z.string(), type: z.string(), modifier: z.string().optional() }),
  bannerInstructions: z
    .array(
      z.object({
        distanceAlongGeometry: z.number(),
        primary: z.object({ text: z.string(), type: z.string().optional(), modifier: z.string().optional() }),
      }),
    )
    .optional(),
})
export const RoutePreview = z.object({
  distance: z.number().nonnegative(),
  duration: z.number().nonnegative(),
  geometry: z.object({
    coordinates: z
      .array(z.tuple([z.number().finite(), z.number().finite()]))
      .min(2)
      .max(100000),
  }),
  legs: z
    .array(
      z.object({
        summary: z.string().optional(),
        steps: z.array(RouteStep),
        annotation: z
          .object({
            maxspeed: z.array(z.object({ speed: z.number().finite().positive().optional(), unit: z.enum(['km/h', 'mph']).optional(), unknown: z.boolean().optional(), none: z.boolean().optional() }).catch({ unknown: true })).optional(),
          })
          .optional()
          .catch(undefined),
      }),
    )
    .optional(),
})
export type RoutePreview = z.infer<typeof RoutePreview>

export async function searchDestinations(client: AppClient, query: string, session: string, proximity: Coordinates | undefined, signal: AbortSignal, device: string): Promise<Suggestion[]> {
  const result = await client.callMethod(device, 'searchNavigation', { query: query.trim(), session, ...proximity, language: navigator.language.split('-')[0] || 'en' }, 45_000)
  signal.throwIfAborted()
  return z.object({ suggestions: z.array(Suggestion) }).parse(result).suggestions
}

export async function retrieveDestination(client: AppClient, suggestion: Suggestion, session: string, signal: AbortSignal, device: string): Promise<Destination> {
  const point = Coordinates.parse(await client.callMethod(device, 'retrieveNavigationLocation', { mapboxId: suggestion.mapbox_id, session }, 45_000))
  signal.throwIfAborted()
  return { ...point, name: suggestion.name, address: suggestion.full_address || suggestion.place_formatted || '' }
}

export async function recentDestinations(client: AppClient, device: string): Promise<Destination[]> {
  return z
    .array(Destination)
    .max(20)
    .parse(await client.callMethod(device, 'getRecentNavDestinations'))
}

export async function sendDestination(client: AppClient, device: string, destination: Destination, selection?: { previewRevision: string; routeIndex: number }) {
  const place = Destination.parse(destination)
  const result = (await client.callMethod(device, 'setNavDestination', { ...place, ...selection })) as { success: number; error?: string }
  if (result?.success !== 1) throw new Error(result?.error || 'The device did not accept the destination.')
}

export async function stopNavigation(client: AppClient, device: string) {
  const result = (await client.callMethod(device, 'clearNavDestination')) as { success: number; error?: string }
  if (result?.success !== 1) throw new Error(result?.error || 'The device did not stop navigation.')
}

export function devicePosition(services: Record<string, any> | undefined, sampledAt?: number, receivedAt?: number): DevicePosition | undefined {
  const now = Date.now()
  const age = (gps: any) =>
    sampledAt !== undefined && Number.isFinite(gps.sampleMonoTime) ? Math.max(0, (sampledAt - gps.sampleMonoTime) * 1000) + Math.max(0, receivedAt === undefined ? 0 : now - receivedAt) : Math.max(0, now - gps.unixTimestampMillis)
  const candidates = [services?.gpsLocation, services?.gpsLocationExternal]
    .filter(
      (gps) =>
        gps?.hasFix &&
        Coordinates.safeParse(gps).success &&
        typeof gps.unixTimestampMillis === 'number' &&
        age(gps) < 10000 &&
        ((sampledAt !== undefined && Number.isFinite(gps.sampleMonoTime)) || Math.abs(now - gps.unixTimestampMillis) < 10000),
    )
    .sort((a, b) => b.unixTimestampMillis - a.unixTimestampMillis)
  const gps = candidates[0]
  if (!gps) return undefined
  const heading = typeof gps.bearingDeg === 'number' && Number.isFinite(gps.bearingDeg) && gps.speed >= 1 && (gps.bearingAccuracyDeg === undefined || gps.bearingAccuracyDeg <= 45) ? ((gps.bearingDeg % 360) + 360) % 360 : undefined
  const car = services?.carState
  const speed = car?.canValid && Number.isFinite(car.vEgo) ? Math.max(0, car.vEgo) : Number.isFinite(gps.speed) ? Math.max(0, gps.speed) : undefined
  const ageMs = age(gps)
  return { ...Coordinates.parse(gps), ...(heading !== undefined ? { heading } : {}), speed, sampleTime: gps.unixTimestampMillis, ageMs }
}
export const distanceLabel = (meters: number, metric = true) =>
  metric ? (meters < 1000 ? `${Math.max(0, Math.round(meters / 10) * 10)} m` : `${(meters / 1000).toFixed(1)} km`) : meters < 160.934 ? `${Math.max(0, Math.round((meters * 3.28084) / 10) * 10)} ft` : `${(meters / 1609.344).toFixed(1)} mi`
export const durationLabel = (seconds: number) => {
  const minutes = Math.max(1, Math.round(seconds / 60))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

let networkLookup: Promise<Coordinates | undefined> | undefined
/** Coarse location of this app's network (about 1 km), from the API. It only centers an empty map. */
export function networkLocation(): Promise<Coordinates | undefined> {
  if (!serverUrls.api) return Promise.resolve(undefined)
  networkLookup ??= fetch(`${serverUrls.api}/v1/nav/locate`, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) })
    .then((response) => (response.ok ? response.json() : undefined))
    .then((value) => Coordinates.safeParse(value).data)
    .catch(() => undefined)
    .finally(() => { networkLookup = undefined })
  return networkLookup
}
