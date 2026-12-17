import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { configureServices, registrationStatus, serviceTermsVersion } from './service-registration.ts'
import { DeviceRpcError, METHOD_NOT_AVAILABLE } from './device-errors.ts'

afterEach(() => mock.restore())
const network = () => spyOn(globalThis as unknown as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, 'fetch')

test('status check fails closed when the API responds with an error', async () => {
  network().mockImplementation(async () => new Response('Unavailable', { status: 503 }))
  await expect(registrationStatus('device')).rejects.toThrow('Cannot check')
})

test('missing service methods explain the required device update', async () => {
  const callMethod = mock(async (): Promise<never> => {
    throw new DeviceRpcError('Method not available: no program provides it', METHOD_NOT_AVAILABLE)
  })
  await expect(configureServices({ callMethod }, 'device', { api: '', storage: '' })).rejects.toThrow('Update VamOS')
  callMethod.mockImplementation(async () => {
    throw new Error('Bluetooth disconnected')
  })
  await expect(configureServices({ callMethod }, 'device', { api: 'https://api.asius.ai', storage: 'https://storage.asius.ai' }, serviceTermsVersion)).rejects.toThrow('Bluetooth disconnected')
})

test('service selection passes terms when activating hosted services and saves app URLs only after the device accepts them', async () => {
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
    expect(callMethod.mock.calls[1]).toEqual(['device', 'setSettings', { settings: { ApiHost: '' } }])
    expect(callMethod.mock.calls[2]).toEqual(['device', 'setStorageHost', { storage: '' }])
    expect([...storage.values()]).toEqual(['{"api":"","storage":""}'])
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('service registration uses the Asius terms of 2026-12-15', () => {
  expect(serviceTermsVersion).toBe('2026-12-15')
})

test('hosted registration passes the Turnstile token to the device with the terms', async () => {
  const storage = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: (key: string, value: string) => storage.set(key, value) } })
  try {
    const callMethod = mock(async (_device: string, _method: string, _params?: unknown): Promise<unknown> => ({ storage: 'https://storage.asius.ai' }))
    await configureServices({ callMethod }, 'device', { api: 'https://api.asius.ai', storage: 'https://storage.asius.ai' }, serviceTermsVersion, '0.turnstile-token')
    expect(callMethod.mock.calls[1]).toEqual(['device', 'setStorageHost', { storage: 'https://storage.asius.ai', terms: serviceTermsVersion, verification: '0.turnstile-token' }])
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
