import { expect, it } from 'bun:test'
import { createIdentity } from './device/session.ts'
import { BluetoothClient } from './device/bluetooth.ts'
import { WebAppClient as AppClient } from './core/web-client.ts'

it('carries authenticated status, settings, access, upload requests and terminal events with no network', async () => {
  const app = await AppClient.fromRandomKeys()
  let receiveApp: (message: string) => void
  let receiveDevice: (message: string) => void
  const device = new BluetoothClient(await createIdentity(), (receive) => {
    receiveDevice = receive
    return {
      connected: true,
      peer: app.publicKey,
      pick: async () => ({ publicKey: app.publicKey }),
      reconnect: async () => ({ publicKey: app.publicKey }),
      close: () => {},
      send: async (message) => {
        receiveApp(message)
        return true
      },
    }
  })
  const bluetooth = await app.createBluetooth((receive) => {
    receiveApp = receive
    return {
      connected: true,
      peer: device.publicKey,
      pick: async () => ({ publicKey: device.publicKey }),
      reconnect: async () => ({ publicKey: device.publicKey }),
      close: () => {},
      send: async (message) => {
        receiveDevice(message)
        return true
      },
    }
  })
  app.peers[device.publicKey] = { publicKey: device.publicKey }
  const results: Record<string, unknown> = {
    saveParams: { IsMetric: 'ok' },
    getNetworkState: {
      capabilities: { hotspot: false, cellular: false },
      currentNetworkMetered: 0,
      gsmApn: '',
      gsmMetered: false,
      gsmRoaming: false,
      localIp: '',
      localIps: [],
      networkMetered: false,
      networkType: 0,
      networks: [],
      tetheringActive: false,
      tetheringPassword: '',
      tetheringSsid: '',
      wifi: {},
    },
    getParams: { UpdaterState: 'idle' },
    getAuthorizedPeers: { peers: [{ publicKey: app.publicKey }] },
    requestRouteUpload: { queued: ['route--0/qlog.zst'], uploaded: [] },
  }
  const received: any[] = []
  const verificationErrors: string[] = []
  device.onerror = bluetooth.onerror = (error) => verificationErrors.push(error)
  app.athena.sendText = async () => {
    throw new Error('Internet must not be used')
  }
  device.onmessage = (text, from) => {
    const body = JSON.parse(text)
    received.push(body)
    const reply = body.type === 'ble-session' ? { type: 'ble-session', ready: true, requestId: body.requestId } : body.type === 'event' ? body : { jsonrpc: '2.0', id: body.id, result: results[body.method] }
    void device.sendText(from, JSON.stringify(reply))
  }
  try {
    expect(app.transportConnected('web')).toBe(false)
    await app.startBleSession(bluetooth)
    app.attachTransport(bluetooth)
    expect(await app.callMethod(device.publicKey, 'saveParams', { params_to_update: { IsMetric: true } })).toEqual(results.saveParams)
    for (const method of ['getNetworkState', 'getParams', 'getAuthorizedPeers', 'requestRouteUpload']) {
      expect(await app.callMethod(device.publicKey, method, method === 'getParams' ? { names: ['UpdaterState'] } : method === 'requestRouteUpload' ? { paths: ['route--0/qlog.zst'] } : undefined)).toEqual(results[method])
    }
    const state = { bootId: 'test', sampledAt: 1, services: { deviceState: { started: true }, extrinsicsCalibration: { calStatus: 'uncalibrated', calPerc: 42 } }, offroadAlerts: [] }
    const live = new Promise((resolve) => {
      app.onevent = (name, payload) => {
        if (name === 'liveState') resolve(payload)
      }
    })
    await device.sendText(app.publicKey, JSON.stringify({ type: 'event', name: 'liveState', payload: { stream: 'test', sequence: 1, full: true, changes: state } }))
    expect(await live).toEqual({ ...state, receivedAt: expect.any(Number) })
    const terminal = new Promise((resolve) => {
      app.onevent = (name, payload) => {
        if (name === 'terminal') resolve(payload)
      }
    })
    await app.sendEvent(device.publicKey, 'terminal', { action: 'open', session: 'test' })
    expect(await terminal).toEqual({ action: 'open', session: 'test' })
    const count = received.length
    await expect(app.callMethod(device.publicKey, 'startStream', { sdp: 'test', cameras: [], bridge_services_out: ['can'] })).rejects.toThrow('Connect to the internet')
    expect(received).toHaveLength(count)
    expect(verificationErrors).toEqual([])
  } finally {
    app.close()
    device.close()
  }
})
