import { RegistrationStatus } from '@asiusai/api/schema'
import type { AppClient } from './app-client.ts'
import { methodUnavailable } from './device-errors.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { hostedServerUrls, normalizeServerUrls, saveServerUrls, serverUrls, type ServerUrls } from './server-urls.ts'

// Hosted storage and relay rooms check the Asius device registry, also in mixed configurations.
export const registrationOrigin = hostedServerUrls.api
export const serviceTermsUrl = 'https://asius.ai/terms-of-service'
export const serviceTermsVersion = '2026-12-15'

async function callServiceMethod(client: Pick<AppClient, 'callMethod'>, device: string, method: string, params: unknown) {
  try {
    return await client.callMethod(device, method, params)
  } catch (error) {
    if (methodUnavailable(error)) throw new Error('Update VamOS before you enable Asius services.')
    throw error
  }
}

export async function registrationStatus(device: string, signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(`${registrationOrigin}/v1/devices/${encodeURIComponent(device)}/registration`, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Cannot check service activation. Please retry.')
  return RegistrationStatus.parse(await response.json()).registered
}

/** `terms` registers the device with Asius services; a new registration also needs the Turnstile `verification` token. */
export async function configureServices(client: Pick<AppClient, 'callMethod'>, device: string, values: ServerUrls, terms?: string, verification?: string) {
  const urls = normalizeServerUrls(values)
  await callServiceMethod(client, device, 'setSettings', { settings: { ApiHost: urls.api } })
  try {
    await client.callMethod(device, 'setStorageHost', terms ? { storage: urls.storage, terms, ...(verification ? { verification } : {}) } : { storage: urls.storage })
  } catch (error) {
    if (!methodUnavailable(error) || terms) {
      if (methodUnavailable(error)) throw new Error('Install or update openpilot before you enable Asius storage services.')
      throw error
    }
  }
  if (device === DEMO_DEVICE_PUBLIC_KEY) return false
  saveServerUrls(urls)
  return urls.api !== serverUrls.api || urls.storage !== serverUrls.storage
}
