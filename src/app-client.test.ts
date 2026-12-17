import { signIdentityToken } from './device/session.ts'
import { describe, expect, it } from 'bun:test'
import { WebAppClient as AppClient } from './core/web-client.ts'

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

describe('web client relay-only behavior', () => {
  it('rejects Bluetooth connections on web', async () => {
    const { app, device } = await clients()
    await expect(app.connectBluetooth({ pick: true, peer: device.publicKey })).rejects.toThrow('iOS or Android app')
    expect(app.transportConnected('bluetooth', device.publicKey)).toBe(false)
    expect(await app.sendText(device.publicKey, 'hello', 'bluetooth')).toBe(false)
    expect(await app.sendBlePing(device.publicKey)).toBe(false)
    app.close()
    device.close()
  })

  it('ignores unsolicited pair-response frames', async () => {
    const { app, device } = await clients()
    let paired = false
    app.onpair = () => {
      paired = true
    }
    app.relay.onmessage?.(JSON.stringify({ type: 'pair-response', publicKey: device.publicKey, name: 'Spoofed', deviceType: 'asius-v0', role: 'write' }), device.publicKey)
    await Promise.resolve()
    expect(paired).toBe(false)
    expect(app.peers[device.publicKey]).toBeUndefined()
    app.close()
    device.close()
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
    app.transportConnected = () => false
    await expect(app.callMethod(device.publicKey, 'startStream', { sdp: 'test', cameras: ['road'], bridgeServicesOut: [] })).rejects.toThrow('Connect to the internet')
    app.close()
    device.close()
  })
})

describe('automatic clock synchronization', () => {
  it('syncs paired devices over web and throttles repeated live messages', async () => {
    const { app, device } = await clients()
    app.peers[device.publicKey] = { publicKey: device.publicKey }
    const calls: { method: string; params: unknown }[] = []
    app.callMethod = async (_peer, method, params) => {
      calls.push({ method, params })
      return method === 'getTimeChallenge' ? { challenge: 'fresh-device-challenge' } : { accepted: true, correction: 'forward' }
    }
    const live = JSON.stringify({ type: 'event', name: 'liveState', payload: {} })
    const before = Date.now()
    app.relay.onmessage?.(live, device.publicKey)
    await Promise.resolve()
    app.relay.onmessage?.(live, device.publicKey)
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
  it('sends the automatic label over network without modifying saved labels', async () => {
    const { app, device } = await clients()
    app.peers[device.publicKey] = { publicKey: device.publicKey, label: 'Existing device name' }
    const messages: { type: string; label?: string }[] = []
    app.relay.sendText = async (_to, text) => {
      messages.push(JSON.parse(text))
      return true
    }
    try {
      await app.sendPairRequest(device.publicKey, 'test-token')
      expect(messages).toMatchObject([{ type: 'pair-request', label: app.label }])
      expect(app.label).not.toContain('Asius')
      expect(app.exportState().peers?.[device.publicKey].label).toBe('Existing device name')
    } finally {
      app.close()
      device.close()
    }
  })
})
