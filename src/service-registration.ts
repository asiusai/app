import type { AppClient } from './app-client.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { hostedServerUrls, normalizeServerUrls, saveServerUrls, serverUrls, type ServerUrls } from './server-urls.ts'

// Hosted storage and relay rooms check the Asius device registry, also in mixed configurations.
export const registrationOrigin = hostedServerUrls.api
export const serviceTermsUrl = 'https://asius.ai/terms-of-service'
export const serviceTermsVersion = '2026-10-22'

async function callServiceMethod(client: Pick<AppClient, 'callMethod'>, device: string, method: string, params: unknown) {
  try {
    return await client.callMethod(device, method, params)
  } catch (error) {
    // Native transports preserve the JSON-RPC message, but not its error code.
    if (error instanceof Error && error.message === 'Method not found') throw new Error('Update the device software before enabling Asius services.')
    throw error
  }
}

export async function registrationStatus(device: string, signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(`${registrationOrigin}/v1/registration/${encodeURIComponent(device)}`, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Cannot check service activation. Please retry.')
  const data = await response.json()
  if (typeof data.registered !== 'boolean') throw new Error('Invalid service activation response')
  return data.registered
}

export async function prepareRegistration(client: Pick<AppClient, 'callMethod'>, device: string) {
  const challenge = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const proof = await callServiceMethod(client, device, 'getServiceRegistration', { challenge, terms: serviceTermsVersion })
  if (typeof proof !== 'string') throw new Error('Update the device software before enabling services.')
  return { challenge, proof }
}

export async function registerDevice(proof: string, token: string, signal?: AbortSignal) {
  const response = await fetch(`${registrationOrigin}/v1/registration`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ proof, token }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  })
  const data = await response.json().catch(() => ({ error: response.status === 429 ? 'Too many activation attempts. Please retry later.' : 'Cannot enable services. Please retry.' }))
  if (!response.ok || data.registered !== true) throw new Error(typeof data.error === 'string' ? data.error : 'Cannot enable services. Please retry.')
}

export async function configureServices(client: Pick<AppClient, 'callMethod'>, device: string, values: ServerUrls) {
  const urls = normalizeServerUrls(values)
  await callServiceMethod(client, device, 'setServiceHosts', urls)
  if (device === DEMO_DEVICE_PUBLIC_KEY) return false
  saveServerUrls(urls)
  return urls.api !== serverUrls.api || urls.storage !== serverUrls.storage
}
