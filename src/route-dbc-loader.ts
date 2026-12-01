import manifest from './dbc/manifest.json'
import { parseDbc, type RouteDbc } from './route-dbc.ts'

// Each database becomes a separate content-hashed asset. App builds need no Python or network access.
const files = import.meta.glob<string>('./dbc/*.dbc', { query: '?raw', import: 'default' })
const fingerprints: Record<string, string> = manifest.fingerprints
const cache = new Map<string, Promise<RouteDbc>>()
export function loadRouteDbc(fingerprint: string): Promise<RouteDbc | undefined> {
  const name = fingerprints[fingerprint]
  if (!name) return Promise.resolve(undefined)
  let result = cache.get(name)
  if (!result) {
    const load = files[`./dbc/${name}.dbc`]
    if (!load) return Promise.reject(new Error('The matching opendbc file is missing.'))
    result = load()
      .then((text) => parseDbc(name, text))
      .catch((error) => {
        cache.delete(name)
        throw error
      })
    cache.set(name, result)
  }
  return result
}
