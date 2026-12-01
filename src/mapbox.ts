// Public read token. Map display does not require an Asius identity or device.
export const mapAccessToken = (import.meta.env as Record<string, string | undefined>).VITE_MAPBOX_TOKEN ?? ''
export const mapApiUrl = 'https://api.mapbox.com'

/** Public location labels and demo navigation. Real navigation belongs to the device. */
export async function publicMapboxFetch(path: string, params: Record<string, string>, signal: AbortSignal) {
  const url = new URL(`${mapApiUrl}/${path}`)
  if (url.origin !== mapApiUrl || !/^\/(search\/searchbox\/v1\/|directions\/v5\/mapbox\/driving-traffic\/)/.test(url.pathname)) throw new Error('Unsupported Mapbox request')
  url.search = new URLSearchParams({ ...params, access_token: mapAccessToken }).toString()
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]), credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error(response.status === 429 ? 'Too many requests. Try again shortly.' : 'Mapbox is unavailable. Try again.')
  return response
}
