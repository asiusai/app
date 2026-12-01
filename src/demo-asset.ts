/** Capacitor returns non-HTTP responses for whole media files on iOS.
 * Its range handler returns HTTP status and headers, including for size checks.
 */
export async function fetchDemoAsset(path: string, options: { head?: boolean; signal?: AbortSignal } = {}) {
  const local = globalThis.location?.protocol === 'capacitor:'
  const response = await fetch(path, {
    signal: options.signal,
    method: options.head && !local ? 'HEAD' : 'GET',
    ...(local ? { headers: { Range: options.head ? 'bytes=0-0' : 'bytes=0-' } } : {}),
  })
  if (!response.ok) throw new Error('Could not load demo recording')
  return response
}
