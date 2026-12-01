import { expect, test } from 'bun:test'
import { deviceStorageOrigin } from './storage-home.ts'

const urls = { api: 'https://api.example', storage: 'https://own-storage.example' }
const respond = (status: number, body: unknown) => (async () => Response.json(body, { status })) as unknown as typeof fetch

test('routes use the storage server published by each owner device', async () => {
  const requested: string[] = []
  const request = (async (url: string) => {
    requested.push(url)
    return Response.json({ storage: 'https://Owner.Example:443' })
  }) as unknown as typeof fetch
  expect(await deviceStorageOrigin('owner', undefined, urls, request)).toBe('https://owner.example')
  expect(requested).toEqual(['https://api.example/v1/devices/owner/storage'])
})

test('only missing pointers fall back to this app storage', async () => {
  expect(await deviceStorageOrigin('owner', undefined, urls, respond(404, { error: 'none' }))).toBe(urls.storage)
  await expect(deviceStorageOrigin('owner', undefined, urls, respond(200, { storage: 'http://insecure.example' }))).rejects.toThrow('Storage URL must use https')
  await expect(deviceStorageOrigin('owner', undefined, urls, (async () => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch)).rejects.toThrow('offline')
  await expect(deviceStorageOrigin('owner', undefined, urls, respond(503, {}))).rejects.toThrow('503')
  await expect(deviceStorageOrigin('owner', undefined, urls, respond(200, { storage: '' }))).rejects.toThrow('Storage is disabled')
  await expect(
    deviceStorageOrigin('owner', undefined, { api: urls.api, storage: '' }, (() => {
      throw new Error('must not request')
    }) as unknown as typeof fetch),
  ).rejects.toThrow('Storage is disabled')
})
