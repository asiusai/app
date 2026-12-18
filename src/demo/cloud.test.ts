import { expect, test } from 'bun:test'
import { StorageClient } from '../storage/client.ts'
import { createStorageIdentity } from '../storage/key-wrap.ts'
import type { AccessDocument } from '../storage/schema.ts'
import { downloadStorageVideo } from '../storage-video.ts'
import { deviceStorageOrigin } from '../storage/storage-home.ts'
import { registrationStatus } from '../service-registration.ts'
import { DemoCloud, DEMO_STORAGE_ORIGIN } from './cloud.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoAccess, unwrapDemoKey } from './keys.ts'
import { demoRecording } from './recording.ts'

const owner = DEMO_DEVICE_PUBLIC_KEY
const routeId = demoRecording.routeId
// A static host without range support: the cloud answers ranges from the whole object.
const staticHost = async (input: string) => {
  const file = Bun.file(new URL(`../../public${new URL(input, 'https://app.asius.ai').pathname}`, import.meta.url))
  return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 })
}
// An app the demo device authorized: its access document grants the app the recording keys.
const app = await createStorageIdentity()
const setup = (access: () => Promise<AccessDocument> = () => demoAccess([app])) => {
  const cloud = new DemoCloud(staticHost, access)
  const client = new StorageClient({
    baseUrl: DEMO_STORAGE_ORIGIN,
    publicKey: app.publicKey,
    security: { request: (method, path, body) => cloud.storage(method, path, body), unwrapKey: (document, keyId) => unwrapDemoKey(document, keyId, app) },
    fetch: (input, init) => cloud.fetch(input, init) ?? Promise.reject(new Error(`Unexpected request ${String(input)}`)),
  })
  return { cloud, client }
}

test('the demo device is registered and stores recordings in the demo storage', async () => {
  const cloud = new DemoCloud(staticHost)
  const real = globalThis.fetch
  const fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => cloud.fetch(input, init) ?? Promise.reject(new Error('real request')), { preconnect: real.preconnect })
  globalThis.fetch = fetch
  try {
    expect(await registrationStatus(owner)).toBe(true)
  } finally {
    globalThis.fetch = real
  }
  expect(await deviceStorageOrigin(owner, undefined, { api: 'https://api.asius.ai', storage: 'https://storage.asius.ai' }, fetch)).toBe(DEMO_STORAGE_ORIGIN)
  expect(cloud.fetch('https://api.asius.ai/v1/devices/another/registration')).toBeUndefined()
})

test('the app decrypts the stored demo drive with the grant the device gave it', async () => {
  const { client } = setup()
  const { routes } = await client.listRoutes(owner)
  expect(routes.map((route) => [route.routeId, route.summary?.status, route.encryption])).toEqual([[routeId, 'complete', undefined]])
  const route = await client.getRoute(owner, routeId)
  expect(route.summary?.durationSeconds).toBeCloseTo(60.2, 1)
  // The full road video stays on the device until the app asks for it.
  expect(route.files.map((file) => file.name).sort()).toEqual(['dcamera.mp4', 'ecamera.mp4', 'qcamera.mp4', 'qlog.zst', 'rlog.zst'])
  // The device-signed index verifies, and every fragment decrypts.
  const video = await downloadStorageVideo(client, owner, route.files.find((file) => file.name === 'qcamera.mp4')!, new AbortController().signal)
  expect(new TextDecoder().decode(await video.slice(4, 8).arrayBuffer())).toBe('ftyp')
  const qlog = route.files.find((file) => file.name === 'qlog.zst')!
  expect([...(await client.downloadBytes({ owner, path: qlog.path })).subarray(0, 4)]).toEqual([0x28, 0xb5, 0x2f, 0xfd])
})

test('without a grant from the device, the app cannot read the drive', async () => {
  const { client } = setup(async () => demoRecording.access)
  await expect(client.listRoutes(owner)).rejects.toThrow('no access grant')
})

test('uploads, preservation, publication, and deletion change only the demo storage', async () => {
  const { cloud, client } = setup()
  const fcamera = demoRecording.files.find((file) => file.file === '0/fcamera.mp4')!
  await expect(client.presignDownload(owner, { path: fcamera.path })).rejects.toThrow('is not stored')
  const before = (await client.getStorageStatus(owner)).usedBytes
  cloud.uploaded.add(fcamera.path)
  expect((await client.listRouteFiles(owner, routeId)).map((file) => file.name)).toContain('fcamera.mp4')
  expect((await client.getStorageStatus(owner)).usedBytes).toBe(before + fcamera.storedLength)

  expect((await client.setRoutePreserved(owner, routeId, true)).preserved).toEqual([routeId])
  expect((await client.setRoutePreserved(owner, routeId, false)).preserved).toEqual([])
  expect(await client.getRoutePublication(owner, routeId)).toEqual({ enabled: false, fileCount: 0, canManage: true })
  await expect(client.setRoutePublication(owner, routeId, { enabled: true, files: [] })).rejects.toThrow('cannot publish')

  const route = await client.getRoute(owner, routeId)
  await expect(client.deleteRoute({ ...route, etag: 'stale' })).rejects.toThrow('Summary changed')
  await client.deleteRoute(route)
  // The app wrote the tombstone with the recording key; the list and the route read it.
  const deleted = await client.getRouteState(owner, routeId)
  expect([deleted.deleted, deleted.summary?.status]).toEqual([true, 'deleted'])
  expect((await client.listRoutes(owner)).routes[0].summary?.status).toBe('deleted')
  expect(await client.listRouteFiles(owner, routeId)).toEqual([])
  await expect(client.deleteRoute(route)).rejects.toThrow('deleted')
})

test('stored objects answer byte ranges and refuse other owners', async () => {
  const { cloud } = setup()
  const file = demoRecording.files.find((entry) => entry.file === '0/qlog.zst')!
  const response = await cloud.fetch(`${DEMO_STORAGE_ORIGIN}/objects/${encodeURIComponent(file.path)}`, { headers: { range: 'bytes=0-3' } })!
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe(`bytes 0-3/${file.storedLength}`)
  expect((await response.arrayBuffer()).byteLength).toBe(4)
  expect((await cloud.storage('GET', '/v1/another/recordings')).status).toBe(403)
})
