import { expect, test } from 'bun:test'
import { StorageClient } from '../storage/client.ts'
import { downloadStorageVideo } from '../storage-video.ts'
import { deviceStorageOrigin } from '../storage/storage-home.ts'
import { registrationStatus } from '../service-registration.ts'
import { DemoCloud, DEMO_STORAGE_ORIGIN } from './cloud.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoRecording } from './recording.ts'

const owner = DEMO_DEVICE_PUBLIC_KEY
const routeId = demoRecording.routeId
// A static host without range support: the cloud answers ranges from the whole object.
const staticHost = async (input: string) => {
  const file = Bun.file(new URL(`../../public${new URL(input, 'https://app.asius.ai').pathname}`, import.meta.url))
  return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 })
}
const setup = () => {
  const cloud = new DemoCloud(staticHost)
  const client = new StorageClient({
    baseUrl: DEMO_STORAGE_ORIGIN,
    publicKey: 'app',
    security: { request: (method, path, body) => cloud.storage(method, path, body), unwrapKey: async () => new Uint8Array() },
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

test('the app reads the stored demo drive through its storage client', async () => {
  const { client } = setup()
  const { routes } = await client.listRoutes(owner)
  expect(routes.map((route) => [route.routeId, route.summary?.status])).toEqual([[routeId, 'complete']])
  const route = await client.getRoute(owner, routeId)
  expect(route.encryption).toBe('none')
  // The full road video stays on the device until the app asks for it.
  expect(route.files.map((file) => file.name).sort()).toEqual(['dcamera.mp4', 'ecamera.mp4', 'qcamera.mp4', 'qlog.zst', 'rlog.zst'])
  const qcamera = route.files.find((file) => file.name === 'qcamera.mp4')!
  // The device-signed index verifies, and every fragment reads.
  const video = await downloadStorageVideo(client, owner, qcamera, new AbortController().signal)
  expect(new TextDecoder().decode(await video.slice(4, 8).arrayBuffer())).toBe('ftyp')
  expect(video.size).toBeGreaterThan(0.99 * demoRecording.files.find((file) => file.file === '0/qcamera.mp4')!.plaintextLength)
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
  const deleted = await client.getRouteState(owner, routeId)
  expect(deleted.deleted).toBe(true)
  expect(await client.listRouteFiles(owner, routeId)).toEqual([])
  await expect(client.deleteRoute(route)).rejects.toThrow('deleted')
})

test('stored objects answer byte ranges and refuse other owners', async () => {
  const { cloud } = setup()
  const path = demoRecording.files.find((file) => file.file === '0/qlog.zst')!.path
  const response = await cloud.fetch(`${DEMO_STORAGE_ORIGIN}/objects/${encodeURIComponent(path)}`, { headers: { range: 'bytes=0-3' } })!
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe(`bytes 0-3/${demoRecording.files.find((file) => file.path === path)!.storedLength}`)
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0x28, 0xb5, 0x2f, 0xfd])
  expect((await cloud.storage('GET', '/v1/another/recordings')).status).toBe(403)
})
