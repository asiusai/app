import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { configureServices, prepareRegistration, registerDevice, registrationStatus, serviceTermsVersion } from './service-registration.ts'
import { DeviceRpcError, METHOD_NOT_AVAILABLE } from './device-errors.ts'

afterEach(() => mock.restore())
const network = () => spyOn(globalThis as unknown as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, 'fetch')

test('activation requests a fresh device proof without exporting an app private key', async () => {
  const callMethod = mock(async (_device: string, _method: string, _params?: unknown) => 'device-signed-proof')
  const first = await prepareRegistration({ callMethod }, 'device')
  const second = await prepareRegistration({ callMethod }, 'device')
  expect(first.challenge).toMatch(/^[a-f0-9]{64}$/)
  expect(second.challenge).not.toBe(first.challenge)
  expect(callMethod.mock.calls[0]).toEqual(['device', 'getServiceRegistration', { challenge: first.challenge, terms: serviceTermsVersion }])
  expect(first.proof).toBe('device-signed-proof')
})

test('registration submits only the device proof and verification token', async () => {
  const request = network().mockImplementation(async (_url, init) => {
    expect(JSON.parse(init?.body as string)).toEqual({ proof: 'signed', token: 'verified' })
    return Response.json({ registered: true }, { status: 201 })
  })
  await registerDevice('signed', 'verified')
  expect(request).toHaveBeenCalledTimes(1)
})

test('activation reports daily limits and never treats a failed status check as registered', async () => {
  network().mockImplementation(async () => Response.json({ error: 'Daily limit reached' }, { status: 429 }))
  await expect(registerDevice('signed', 'verified')).rejects.toThrow('Daily limit reached')
  await expect(registrationStatus('device')).rejects.toThrow('Cannot check')
})

test('activation handles non-JSON edge errors with retry guidance', async () => {
  network().mockImplementation(async () => new Response('Too many attempts', { status: 429 }))
  await expect(registerDevice('signed', 'verified')).rejects.toThrow('Too many activation attempts. Please retry later.')
})

test('missing service methods explain the required device update', async () => {
  const callMethod = mock(async (): Promise<never> => {
    throw new DeviceRpcError('Method not available: no program provides it', METHOD_NOT_AVAILABLE)
  })
  await expect(prepareRegistration({ callMethod }, 'device')).rejects.toThrow('Update VamOS')
  await expect(configureServices({ callMethod }, 'device', { api: '', storage: '' })).rejects.toThrow('Update VamOS')
  callMethod.mockImplementation(async () => {
    throw new Error('Bluetooth disconnected')
  })
  await expect(prepareRegistration({ callMethod }, 'device')).rejects.toThrow('Bluetooth disconnected')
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
