import { useEffect, useState } from 'react'
import { ArrowRight, MapPin } from 'lucide-react'
import { z } from 'zod'
import type { AppClient } from './app-client.ts'
import { publicMapboxFetch } from './mapbox.ts'

const towns = new WeakMap<AppClient, Map<string, Promise<string>>>()
const PlaceNames = z.object({ features: z.array(z.object({ properties: z.object({ name: z.string().min(1).max(256) }) })) })

export function townAt(client: AppClient, latitude: number, longitude: number) {
  // Round coordinates and reuse lookups only within this app session.
  // Mapbox Search Box results must not be persisted in browser storage.
  const params = { latitude: latitude.toFixed(2), longitude: longitude.toFixed(2), types: 'place', limit: '1' }
  const key = new URLSearchParams(params).toString()
  let cache = towns.get(client)
  if (!cache) {
    cache = new Map()
    towns.set(client, cache)
  }
  let result = cache.get(key)
  if (!result) {
    result = publicMapboxFetch('search/searchbox/v1/reverse', params, AbortSignal.timeout(5000))
      .then(async (response) => PlaceNames.parse(await response.json()).features[0]?.properties.name ?? '')
      .catch(() => {
        cache.delete(key)
        return ''
      })
    cache.set(key, result)
    if (cache.size > 200) cache.delete(cache.keys().next().value!)
  }
  return result
}

function useTown(client: AppClient, place?: { latitude: number; longitude: number } | null) {
  const [name, setName] = useState('')
  const latitude = place?.latitude
  const longitude = place?.longitude
  useEffect(() => {
    let alive = true
    setName('')
    if (latitude !== undefined && longitude !== undefined)
      void townAt(client, latitude, longitude).then((value) => {
        if (alive) setName(value)
      })
    return () => {
      alive = false
    }
  }, [client, latitude, longitude])
  return name
}

export function RouteTown({ client, latitude, longitude }: { client: AppClient; latitude: number; longitude: number }) {
  const name = useTown(client, { latitude, longitude })
  return name ? (
    <small title="Place names: Mapbox">
      <MapPin size={12} style={{ display: 'inline' }} /> {name}
    </small>
  ) : null
}

/** Start and end towns of a drive. One name when both are the same town. */
export function RouteTrip({ client, start, end }: { client: AppClient; start?: { latitude: number; longitude: number } | null; end?: { latitude: number; longitude: number } | null }) {
  const from = useTown(client, start)
  const to = useTown(client, end)
  if (!from && !to) return null
  return (
    <small className="route-trip" title="Place names: Mapbox">
      <MapPin size={12} aria-hidden="true" />
      {from && to && from !== to ? (
        <>
          {from} <ArrowRight size={12} aria-label="to" /> {to}
        </>
      ) : (
        from || to
      )}
    </small>
  )
}
