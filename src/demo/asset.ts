import { Capacitor } from '@capacitor/core'

// Web deployments include the samples. Native packages fetch those same files.
export const demoAssetUrl = (path: string) => (Capacitor.isNativePlatform() ? new URL(path, 'https://app.asius.ai').href : path)

export async function fetchDemoAsset(path: string, options: { head?: boolean; signal?: AbortSignal } = {}) {
  try {
    const response = await fetch(demoAssetUrl(path), {
      signal: options.signal,
      method: options.head ? 'HEAD' : 'GET',
      credentials: 'omit',
    })
    if (!response.ok) throw new Error(`Demo download failed (${response.status})`)
    return response
  } catch (error) {
    options.signal?.throwIfAborted()
    throw new Error('Could not load the demo recording. Check your internet connection and try again.', { cause: error })
  }
}
