import { beforeEach, expect, test, vi } from 'bun:test'
import fixture from '../../native/android/fixtures/protocol.json'
import { NativeClient } from './native-client.ts'
import { serverUrls } from '../server-urls.ts'

const bridge = { initialize: vi.fn(), addListener: vi.fn(), configure: vi.fn(), persist: vi.fn(), request: vi.fn(), close: vi.fn(), relayRoom: vi.fn(), authenticatedRequest: vi.fn() }
const loadClient = () => NativeClient.load(false, bridge as unknown as Parameters<typeof NativeClient.load>[1])

test('private routes pass each device storage origin to the native bridge', async () => {
  const client = await loadClient()
  bridge.authenticatedRequest.mockResolvedValue({ status: 200, headers: {}, body: 'e30' })
  for (const owner of ['first', 'second']) {
    const storageOrigin = `https://${owner}.example`
    const path = `/v1/${owner}/routes`
    expect((await client.authenticatedRequest('storage', path, { storageOrigin })).status).toBe(200)
    expect(bridge.authenticatedRequest).toHaveBeenLastCalledWith(expect.objectContaining({ service: 'storage', path, storageOrigin, identity: fixture.publicKey }))
  }
  client.close()
})

test('native startup receives server preferences before making requests', async () => {
  const client = await loadClient()
  expect(bridge.initialize).toHaveBeenCalledWith({ reset: false, serverUrls })
  client.close()
})

test('native QR handoffs explicitly use the temporary endpoint; device rooms do not', async () => {
  const client = await loadClient()
  await client.openRelayRoom(client.publicKey, 'ab'.repeat(32), true)
  expect(bridge.relayRoom).toHaveBeenLastCalledWith({ identity: fixture.publicKey, peer: fixture.publicKey, invitation: 'ab'.repeat(32), handoff: true })
  await client.openRelayRoom(fixture.recipientPublicKey)
  expect(bridge.relayRoom).toHaveBeenLastCalledWith({ identity: fixture.publicKey, peer: fixture.recipientPublicKey, invitation: undefined, handoff: false })
  client.close()
})

beforeEach(() => {
  vi.clearAllMocks()
  bridge.initialize.mockResolvedValue({
    publicKey: fixture.publicKey,
    peers: {},
    web: { kind: 'web', connected: false, connecting: false },
    bluetooth: { kind: 'bluetooth', connected: false, connecting: false },
  })
  bridge.addListener.mockImplementation(async () => ({ remove: vi.fn() }))
})

test('UI detach keeps the native session and can attach again', async () => {
  const client = await loadClient()
  const handle = await bridge.addListener.mock.results[0].value
  client.close()
  client.configure({ peer: '', bluetoothDevices: {}, active: true, pairing: false, relay: 'wss://api.asius.ai' })
  await client.persist()
  expect(handle.remove).toHaveBeenCalledTimes(1)
  expect(bridge.close).not.toHaveBeenCalled()
  expect(bridge.addListener).toHaveBeenCalledTimes(2)
  expect(bridge.configure).toHaveBeenCalledWith(expect.objectContaining({ identity: fixture.publicKey }))
  client.close()
})

test('snapshot replay does not make old telemetry fresh and forwards native latency', async () => {
  const client = await loadClient()
  const deliver = bridge.addListener.mock.calls[0][1]
  const event = { type: 'event', name: 'liveState', from: fixture.recipientPublicKey, payload: { ignition: false }, receivedAt: 1000 }
  client.onevent = vi.fn()
  client.onblelatency = vi.fn()
  deliver(event)
  deliver({ type: 'snapshot', publicKey: client.publicKey, events: [event] })
  deliver({ ...event, receivedAt: 900 })
  expect(client.onevent).toHaveBeenCalledTimes(1)
  deliver({ ...event, receivedAt: 1100 })
  expect(client.onevent).toHaveBeenCalledTimes(2)
  deliver({ type: 'bleLatency', peer: fixture.recipientPublicKey, milliseconds: 47 })
  expect(client.onblelatency).toHaveBeenCalledWith(fixture.recipientPublicKey, 47)
  client.close()
})

test('device requests use the native bridge and retain result validation', async () => {
  const client = await loadClient()
  bridge.request.mockResolvedValue({ result: 'hello' })
  expect(await client.callMethod(fixture.recipientPublicKey, 'echo', { message: 'hello' })).toBe('hello')
  expect(bridge.request).toHaveBeenCalledWith({ identity: fixture.publicKey, peer: fixture.recipientPublicKey, method: 'echo', params: { message: 'hello' }, timeout: 10000 })
  bridge.request.mockResolvedValue({ result: 123 })
  await expect(client.callMethod(fixture.recipientPublicKey, 'echo', { message: 'hello' })).rejects.toThrow()
  client.close()
})

test('phone resume preserves a car selection while an explicit phone choice can replace it', async () => {
  const client = await loadClient()
  const deliver = bridge.addListener.mock.calls[0][1]
  const phone = fixture.recipientPublicKey
  const car = fixture.publicKey
  client.peers = { [phone]: { publicKey: phone }, [car]: { publicKey: car } }
  client.onselectionchange = vi.fn()
  const options = { peer: phone, bluetoothDevices: {}, active: true, pairing: false, relay: 'wss://api.asius.ai' }
  client.configure(options)
  await client.persist()
  expect(bridge.configure).toHaveBeenLastCalledWith(expect.objectContaining({ options: { ...options, selectPeer: true } }))
  deliver({ type: 'snapshot', publicKey: client.publicKey, selected: car })
  expect(client.selectedPeer).toBe(car)
  expect(client.onselectionchange).toHaveBeenCalledWith(car)
  client.configure({ ...options, active: false })
  client.configure(options)
  await client.persist()
  expect(bridge.configure).toHaveBeenLastCalledWith(expect.objectContaining({ options: { ...options, selectPeer: false } }))
  client.configure({ ...options, peer: car })
  client.configure(options)
  await client.persist()
  expect(bridge.configure).toHaveBeenLastCalledWith(expect.objectContaining({ options: { ...options, selectPeer: true } }))
  deliver({ type: 'snapshot', publicKey: client.publicKey, selected: 'unpaired' })
  expect(client.selectedPeer).toBe(car)
  client.close()
})
