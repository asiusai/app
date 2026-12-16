import { signIdentityToken } from './device/session.ts'
import { describe, expect, it } from 'bun:test'
import { WebAppClient as AppClient } from './core/web-client.ts'
import { type DeviceRpcError, NOT_AUTHORIZED } from './device-errors.ts'

const clients = async () => ({ app: await AppClient.fromRandomKeys(), device: await AppClient.fromRandomKeys() })

describe('forgetting a device', () => {
  it('removes only the local peer and closes its pending calls without revoking device access', async () => {
    const { app, device } = await clients()
    const other = await AppClient.fromRandomKeys()
    app.peers[device.publicKey] = { publicKey: device.publicKey }
    app.peers[other.publicKey] = { publicKey: other.publicKey }
    const methods: string[] = []
    app.relay.sendText = async (_to, text) => {
      methods.push(JSON.parse(text).method)
      return true
    }
    const pending = app.callMethod(device.publicKey, 'getAuthorizedPeers').catch((error: Error) => error)
    expect(app.removePeer(device.publicKey)).toBe(true)
    expect(await pending).toEqual(new Error('Device client closed'))
    expect(methods).toEqual(['getAuthorizedPeers'])
    expect(app.exportState().peers?.[device.publicKey]).toBeUndefined()
    expect(app.exportState().peers?.[other.publicKey]).toBeDefined()
    expect(app.removePeer(device.publicKey)).toBe(false)
    app.close()
    device.close()
    other.close()
  })
})

describe('Bluetooth authorization and reconnects', () => {
  const bluetooth = async (app: AppClient, peer: string) =>
    app.createBluetooth(() => ({
      connected: true,
      peer,
      pick: async () => ({ publicKey: peer }),
      reconnect: async () => ({ publicKey: peer }),
      send: async () => true,
      close: () => {},
    }))

  it('waits for the signed device session acknowledgement even for a peer known over Wi-Fi', async () => {
    const { app, device } = await clients()
    app.peers[device.publicKey] = { publicKey: device.publicKey }
    const transport = await bluetooth(app, device.publicKey)
    let id = ''
    transport.sendText = async (_peer, text) => {
      id = JSON.parse(text).id
      return true
    }
    let ready = false
    const session = app.startBleSession(transport).then(() => {
      ready = true
    })
    await Promise.resolve()
    expect(ready).toBe(false)
    transport.onmessage?.(JSON.stringify({ type: 'ble-session', ready: true, id: 'old-request' }), device.publicKey)
    await Promise.resolve()
    expect(ready).toBe(false)
    transport.onmessage?.(JSON.stringify({ type: 'ble-session', ready: true, id }), device.publicKey)
    await session
    expect(ready).toBe(true)
    app.close()
    device.close()
  })

  it('reports device authorization rejection instead of showing Bluetooth connected', async () => {
    const { app, device } = await clients()
    const transport = await bluetooth(app, device.publicKey)
    transport.sendText = async (_peer, text) => {
      transport.onmessage?.(JSON.stringify({ type: 'ble-error', error: { code: NOT_AUTHORIZED, message: 'App is not authorized' }, id: JSON.parse(text).id }), device.publicKey)
      return true
    }
    const error = (await app.startBleSession(transport).catch((failure: unknown) => failure)) as DeviceRpcError
    expect([error.code, error.message]).toEqual([NOT_AUTHORIZED, 'App is not authorized'])
    app.close()
    device.close()
  })

  it.each([false, true])('binds RPCs to the replacement Bluetooth transport after reconnecting (close first: %s)', async (closeFirst) => {
    const { app, device } = await clients()
    const first = await bluetooth(app, device.publicKey)
    const next = await bluetooth(app, device.publicKey)
    const sends: string[] = []
    for (const [name, transport] of [
      ['first', first],
      ['next', next],
    ] as const) {
      transport.sendText = async (_peer, text) => {
        const message = JSON.parse(text)
        sends.push(name)
        transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: message.params.message }), device.publicKey)
        return true
      }
    }
    app.attachTransport(first)
    expect(await app.callMethod(device.publicKey, 'echo', { message: 'before' })).toBe('before')
    if (closeFirst) app.close('bluetooth')
    app.attachTransport(next)
    expect(await app.callMethod(device.publicKey, 'echo', { message: 'after' })).toBe('after')
    expect(sends).toEqual(['first', 'next'])
    app.close()
    device.close()
  })

  it('loads bounded route geometry and navigation controls over Bluetooth', async () => {
    const { app, device } = await clients()
    const ble = await bluetooth(app, device.publicKey)
    const sent: string[] = []
    app.transportConnected = () => true
    for (const [name, transport] of [
      ['web', app.relay],
      ['bluetooth', ble],
    ] as const) {
      transport.sendText = async (_peer, text) => {
        const request = JSON.parse(text)
        sent.push(`${name}:${request.method}`)
        const result = request.method === 'getNavigationRoute' ? { revision: 'a'.repeat(64), offset: 0, total: 1, chunk: 'AA==', nextOffset: 1, done: true } : null
        transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), device.publicKey)
        return true
      }
    }
    app.attachTransport(ble)
    try {
      await app.callMethod(device.publicKey, 'getNavigationRoute', { revision: 'a'.repeat(64), offset: 0 })
      await app.callMethod(device.publicKey, 'setNavigationDestination', { destination: { latitude: 59.4, longitude: 24.7, name: 'Home', address: 'Tallinn' } })
      await app.callMethod(device.publicKey, 'setNavigationDestination', { destination: null })
      expect(sent).toEqual(['bluetooth:getNavigationRoute', 'bluetooth:setNavigationDestination', 'bluetooth:setNavigationDestination'])
      app.transportConnected = (kind) => kind === 'bluetooth'
      await app.callMethod(device.publicKey, 'getNavigationRoute', { revision: 'a'.repeat(64) })
      expect(sent.at(-1)).toBe('bluetooth:getNavigationRoute')
    } finally {
      app.close()
      device.close()
    }
  })
})

describe('network pairing and media', () => {
  it('does not save a device until its pairing acknowledgement arrives', async () => {
    const { app, device } = await clients()
    const token = await signIdentityToken(device.identity, { type: 'pair', to: device.publicKey, jti: crypto.randomUUID() }, 300)
    if (!token) throw new Error('missing token')
    app.transportConnected = () => true
    app.openRelayRoom = async () => {}
    app.sendPairRequest = async () => true
    expect(await app.addPairingToken(token)).toBeDefined()
    expect(app.peers[device.publicKey]).toBeUndefined()
    const paired = app.pair(token)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(app.peers[device.publicKey]).toBeUndefined()
    app.relay.onmessage?.(JSON.stringify({ type: 'pair-response', publicKey: device.publicKey, name: 'Test device', deviceType: 'asius-v0' }), device.publicKey)
    expect((await paired).label).toBe('Test device')
    expect(app.peers[device.publicKey].deviceType).toBe('asius-v0')
    const restored = AppClient.fromIdentity(app.identity, app.exportState().peers)
    expect(restored.peers[device.publicKey].deviceType).toBe('asius-v0')
    restored.close()
    app.close()
    device.close()
  })

  it('rejects a failed pairing send without creating a peer', async () => {
    const { app, device } = await clients()
    app.transportConnected = () => true
    app.openRelayRoom = async () => {}
    app.sendPairRequest = async () => false
    await expect(app.pair((await signIdentityToken(device.identity, { type: 'pair', to: device.publicKey, jti: crypto.randomUUID() }, 300))!)).rejects.toThrow('Could not send')
    expect(app.peers[device.publicKey]).toBeUndefined()
    app.close()
    device.close()
  })

  it('requires the network for live video', async () => {
    const { app, device } = await clients()
    app.transportConnected = (kind) => kind === 'bluetooth'
    await expect(app.callMethod(device.publicKey, 'startStream', { sdp: 'test', cameras: ['road'], bridgeServicesOut: [] })).rejects.toThrow('Connect to the internet')
    app.close()
    device.close()
  })
})

describe('automatic clock synchronization', () => {
  it.each(['web', 'bluetooth'] as const)('syncs paired devices over %s and throttles repeated live messages', async (kind) => {
    const { app, device } = await clients()
    app.peers[device.publicKey] = { publicKey: device.publicKey }
    const calls: { method: string; params: unknown }[] = []
    app.callMethod = async (_peer, method, params) => {
      calls.push({ method, params })
      return method === 'getTimeChallenge' ? { challenge: 'fresh-device-challenge' } : { accepted: true, correction: 'forward' }
    }
    const transport =
      kind === 'web'
        ? app.relay
        : await app.createBluetooth(() => ({
            connected: true,
            peer: device.publicKey,
            pick: async () => ({ publicKey: device.publicKey }),
            reconnect: async () => ({ publicKey: device.publicKey }),
            send: async () => true,
            close: () => {},
          }))
    const live = JSON.stringify({ type: 'event', name: 'liveState', payload: {} })
    const before = Date.now()
    transport.onmessage?.(live, device.publicKey)
    await Promise.resolve()
    transport.onmessage?.(live, device.publicKey)
    await Promise.resolve()
    expect(calls.map((call) => call.method)).toEqual(['getTimeChallenge', 'syncTime'])
    const sample = calls[1].params as { challenge: string; unixTimeMs: number }
    expect(sample.challenge).toBe('fresh-device-challenge')
    expect(sample.unixTimeMs).toBeGreaterThanOrEqual(before)
    expect(sample.unixTimeMs).toBeLessThanOrEqual(Date.now())
    app.close()
    device.close()
  })

  it('does not set clocks for unknown peers', async () => {
    const { app, device } = await clients()
    let called = false
    app.callMethod = async () => {
      called = true
    }
    app.relay.onmessage?.(JSON.stringify({ type: 'event', name: 'liveState', payload: {} }), device.publicKey)
    await Promise.resolve()
    expect(called).toBe(false)
    app.close()
    device.close()
  })
})

describe('pairing app labels', () => {
  it('sends the automatic label over network and Bluetooth without modifying saved labels', async () => {
    const { app, device } = await clients()
    app.peers[device.publicKey] = { publicKey: device.publicKey, label: 'Existing device name' }
    const messages: { type: string; label?: string }[] = []
    app.relay.sendText = async (_to, text) => {
      messages.push(JSON.parse(text))
      return true
    }
    const transport = await app.createBluetooth(() => ({
      connected: true,
      peer: device.publicKey,
      pick: async () => ({ publicKey: device.publicKey }),
      reconnect: async () => ({ publicKey: device.publicKey }),
      send: async () => true,
      close: () => {},
    }))
    transport.sendText = async (_to, text) => {
      messages.push(JSON.parse(text))
      return true
    }
    try {
      await app.sendPairRequest(device.publicKey, 'test-token')
      await app.sendBlePairRequest(transport, 'test-request')
      expect(messages).toMatchObject([
        { type: 'pair-request', label: app.label },
        { type: 'ble-pair-request', label: app.label },
      ])
      expect(app.label).not.toContain('Asius')
      expect(app.exportState().peers?.[device.publicKey].label).toBe('Existing device name')
    } finally {
      app.close()
      device.close()
    }
  })
})
