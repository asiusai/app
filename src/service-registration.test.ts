import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { configureServices, registerDevice, registrationStatus, serviceTermsVersion } from './service-registration.ts'
import { DeviceRpcError, METHOD_NOT_AVAILABLE } from './device-errors.ts'

afterEach(() => mock.restore())
const network = () => spyOn(globalThis as unknown as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, 'fetch')
const signedReply = { authorization: 'Asius signedproof', body: JSON.stringify({ terms: serviceTermsVersion, factoryCertificate: 'cert.sig' }) }

test('registration submits the device-signed request and factory certificate to /v1/devices/{address}/registration', async () => {
  const callMethod = mock(async (_device: string, _method: string, _params?: unknown) => signedReply)
  const request = network().mockImplementation(async (url, init) => {
    expect(String(url)).toEndWith('/v1/devices/device/registration')
    expect((init?.headers as Record<string, string>).authorization).toBe('Asius signedproof')
    expect(init?.body).toBe(signedReply.body)
    return Response.json({ registered: true, created: true }, { status: 201 })
  })
  await registerDevice({ callMethod }, 'device')
  expect(callMethod.mock.calls[0]).toEqual(['device', 'getServiceRegistration', { terms: serviceTermsVersion }])
  expect(request).toHaveBeenCalledTimes(1)
})

test('activation maps error codes and never treats a failed status check as registered', async () => {
  const callMethod = mock(async () => signedReply)
  network().mockImplementation(async () => Response.json({ error: { code: 'factory_certificate_required', message: 'Missing' } }, { status: 403 }))
  await expect(registerDevice({ callMethod }, 'device')).rejects.toThrow('no factory certificate')
  network().mockImplementation(async () => Response.json({ error: { code: 'rate_limited', message: 'Slow down' } }, { status: 429 }))
  await expect(registerDevice({ callMethod }, 'device')).rejects.toThrow('Too many activation attempts')
  await expect(registrationStatus('device')).rejects.toThrow('Cannot check')
})

test('activation handles non-JSON edge errors with retry guidance', async () => {
  const callMethod = mock(async () => signedReply)
  network().mockImplementation(async () => new Response('Too many attempts', { status: 429 }))
  await expect(registerDevice({ callMethod }, 'device')).rejects.toThrow('Cannot enable services. Please retry.')
})

test('missing service methods explain the required device update', async () => {
  const callMethod = mock(async (): Promise<never> => {
    throw new DeviceRpcError('Method not available: no program provides it', METHOD_NOT_AVAILABLE)
  })
  await expect(registerDevice({ callMethod }, 'device')).rejects.toThrow('Update VamOS')
  await expect(configureServices({ callMethod }, 'device', { api: '', storage: '' })).rejects.toThrow('Update VamOS')
  callMethod.mockImplementation(async () => {
    throw new Error('Bluetooth disconnected')
  })
  await expect(registerDevice({ callMethod }, 'device')).rejects.toThrow('Bluetooth disconnected')
})

test('service selection saves app URLs only after the device accepts the same URLs', async () => {
  const storage = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: (key: string, value: string) => storage.set(key, value) } })
  try {
    const callMethod = mock(async (_device: string, _method: string, _params?: unknown): Promise<unknown> => {
      expect(storage.size).toBe(0)
      throw new Error('Park before changing services')
    })
    await expect(configureServices({ callMethod }, 'device', { api: '', storage: '' })).rejects.toThrow('Park')
    expect(storage.size).toBe(0)
    callMethod.mockImplementation(async () => ({ api: '', storage: '' }))
    expect(await configureServices({ callMethod }, 'device', { api: '', storage: '' })).toBe(true)
    expect(callMethod.mock.calls[1]).toEqual(['device', 'setServiceHosts', { api: '', storage: '' }])
    expect([...storage.values()]).toEqual(['{"api":"","storage":""}'])
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('service registration uses the Asius terms of 2026-12-15', () => {
  expect(serviceTermsVersion).toBe('2026-12-15')
})
