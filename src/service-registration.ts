import { z } from 'zod'
import { RegistrationStatus, responseErrorCode, type ErrorCode } from '@asiusai/api/schema'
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

/** The device signs its registration request (VamOS agent getServiceRegistration), including its factory certificate. */
const SignedRegistration = z.object({ authorization: z.string().startsWith('Asius ').max(16384), body: z.string().max(16384) })
const REGISTRATION_ERRORS: Partial<Record<ErrorCode, string>> = {
  rate_limited: 'Too many activation attempts. Please retry later.',
  forbidden: 'Service activation was refused. Try again.',
  clock_skew: 'The device clock is wrong. Connect the device to the internet and try again.',
  factory_certificate_required: 'This device has no factory certificate. Contact support@asius.ai.',
  factory_certificate_invalid: 'The factory certificate of this device is invalid. Contact support@asius.ai.',
  factory_certificate_mismatch: 'The factory certificate belongs to another device. Contact support@asius.ai.',
}

export async function registerDevice(client: Pick<AppClient, 'callMethod'>, device: string, signal?: AbortSignal) {
  const signed = SignedRegistration.safeParse(await callServiceMethod(client, device, 'getServiceRegistration', { terms: serviceTermsVersion }))
  if (!signed.success) throw new Error('Update VamOS before you enable Asius services.')
  const response = await fetch(`${registrationOrigin}/v1/devices/${encodeURIComponent(device)}/registration`, {
    method: 'POST',
    headers: { authorization: signed.data.authorization, 'content-type': 'application/json' },
    body: signed.data.body,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  })
  if (response.ok) return
  throw new Error(REGISTRATION_ERRORS[await responseErrorCode(response)] ?? 'Cannot enable services. Please retry.')
}

export async function configureServices(client: Pick<AppClient, 'callMethod'>, device: string, values: ServerUrls) {
  const urls = normalizeServerUrls(values)
  await callServiceMethod(client, device, 'setServiceHosts', urls)
  if (device === DEMO_DEVICE_PUBLIC_KEY) return false
  saveServerUrls(urls)
  return urls.api !== serverUrls.api || urls.storage !== serverUrls.storage
}
