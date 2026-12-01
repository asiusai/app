import { normalizeServerUrls, serverUrls } from '../server-urls.ts'

/** Resolve the device's storage selection. Only a missing pointer uses the app's default. */
export async function deviceStorageOrigin(owner: string, signal?: AbortSignal, urls = serverUrls, request: typeof fetch = fetch) {
  const disabled = () => new Error('Storage is disabled. Select a storage server in App settings.')
  if (!urls.storage) throw disabled()
  if (urls.api) {
    const timeout = AbortSignal.timeout(10_000)
    const response = await request(`${urls.api}/v1/devices/${encodeURIComponent(owner)}/storage`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      credentials: 'omit',
      redirect: 'error',
    })
    if (response.status === 404) return urls.storage
    if (!response.ok) throw new Error(`Device storage lookup failed (${response.status})`)
    const storage = normalizeServerUrls({ api: '', storage: ((await response.json()) as { storage?: unknown }).storage as string }).storage
    if (!storage) throw disabled()
    return storage
  }
  return urls.storage
}
