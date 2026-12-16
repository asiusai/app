import { LiveStateDecoder } from './live-state.ts'
import { LiveStateTiming } from './live-state-timing.ts'
import { NavigationProxy } from './navigation-proxy.ts'
import { BluetoothClient, type BluetoothTransportFactory } from '../device/bluetooth.ts'
import { RelayClient } from '../device/client.ts'
import { decodeJWT, PairingToken, parseJSON } from '../device/helpers.ts'
import { verifyPairingInvitation } from '../device/session.ts'
import type { WebIdentity } from './web-identity.ts'
import { createStorageIdentity } from '../storage/key-wrap.ts'
import { serviceUrl, webAuthorization } from './auth-request.ts'
import type { AuthService, AuthRequest } from './types.ts'
import { unwrapAccessKey } from '../storage/crypto.ts'
import type { AccessDocument } from '../storage/schema.ts'
import { deviceRpc } from '../device/rpc.ts'
import type { TransportClient } from '../device/transport.ts'
import { DEVICE_METHODS, type DeviceMethod } from '../device-methods.ts'
import { z } from 'zod'
import { appLabel } from '../app-label.ts'
import { rpcError, type DeviceRpcError } from '../device-errors.ts'
import { relayUrl, serverUrls } from '../server-urls.ts'

const PairResponse = z.object({
  type: z.literal('pair-response'),
  publicKey: z.string(),
  deviceType: z.string().optional(),
  name: z.string().optional(),
  role: z.enum(['write', 'read', 'storage']).optional(),
})
const BleError = z.object({ type: z.literal('ble-error'), id: z.string().nullish(), error: z.object({ code: z.number().optional(), message: z.string(), data: z.unknown().optional() }) })
const BlePong = z.object({ type: z.literal('ble-pong'), id: z.string() })
const Event = z.object({ type: z.literal('event'), name: z.string(), payload: z.unknown().optional() })
const WEB_DEVICE_IDLE_MS = 5000
const WEB_PROBE_TIMEOUT_MS = 3000

import type { AppPeer, AppClientState, TransportKind, TransportState, EventListener, RpcHandler, SessionOptions, BluetoothConnectOptions } from './types.ts'
import { deviceModelName } from './device-model.ts'
import { AsiusBluetoothTransport } from '../bluetooth.ts'
export class WebAppClient {
  readonly native = false
  private options?: SessionOptions
  private timer?: ReturnType<typeof setInterval>
  private webHealthTimer?: ReturnType<typeof setInterval>
  private webConnecting = false
  private webConnectedAt = 0
  private webActivity = new Map<string, number>()
  private webProbe?: { peer: string; started: number }
  private bleConnecting = false
  private lastPing = 0
  private relayUrl = relayUrl(serverUrls.api)

  configure = (options: SessionOptions) => {
    if (this.options?.peer && this.options.peer !== options.peer) this.relay.closeRoom(this.options.peer)
    if (!options.relay || (this.options && this.options.relay !== options.relay)) this.close('web')
    this.options = options
    // QR pairing can open the device room before the UI selects that device.
    if (options.peer && this.peers[options.peer] && this.relay.connectedTo(options.peer)) {
      this.webConnectedAt = performance.now()
      this.ontransportchange?.({ kind: 'web', peer: options.peer, connected: true, connecting: false })
    }
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), 5000)
      this.webHealthTimer = setInterval(this.checkWebHealth, 1000)
      if (typeof window !== 'undefined') window.addEventListener('online', this.resumeNetwork)
    }
    void this.tick()
  }

  private resumeNetwork = () => void this.tick()

  private tick = async () => {
    const options = this.options
    if (!options) return
    this.checkWebHealth()
    if (options.active && options.relay && options.peer && !this.transportConnected('web', options.peer) && !this.webConnecting && (typeof navigator === 'undefined' || navigator.onLine)) {
      this.webConnecting = true
      this.ontransportchange?.({ kind: 'web', connected: false, connecting: true })
      void this.connect(options.relay)
        .then(
          () => this.ontransportchange?.({ kind: 'web', connected: true, connecting: false }),
          (error) => {
            this.ontransportchange?.({ kind: 'web', connected: false, connecting: false, error: String(error.message ?? error) })
          },
        )
        .finally(() => {
          this.webConnecting = false
        })
    }
    for (const [peer, transport] of this.bluetooth) {
      if ((peer !== options.peer || !options.active) && !this.pairing.has(peer)) {
        await transport.close()
        this.bluetooth.delete(peer)
      }
    }
    const deviceId = options.bluetoothDevices[options.peer]
    if (options.active && !options.pairing && this.peers[options.peer] && deviceId && AsiusBluetoothTransport.canReconnect(deviceId) && !this.bleConnecting && !this.transportConnected('bluetooth', options.peer)) {
      void this.connectBluetooth({ pick: false, peer: options.peer }).catch(() => {})
    }
    if (Date.now() - this.lastPing > 10000) {
      this.lastPing = Date.now()
      for (const [peer, transport] of this.bluetooth) if (transport.connected) void this.sendBlePing(peer)
    }
  }

  private checkWebHealth = () => {
    const options = this.options
    if (!options?.active || options.pairing || this.pairing.size || !this.peers[options.peer] || !this.transportConnected('web', options.peer)) {
      this.webProbe = undefined
      return
    }
    if (this.webProbe?.peer !== options.peer) this.webProbe = undefined
    const now = performance.now()
    if (this.webProbe) {
      if (now - this.webProbe.started >= WEB_PROBE_TIMEOUT_MS) {
        this.close('web')
        void this.tick()
      }
      return
    }
    if (now - (this.webActivity.get(options.peer) ?? this.webConnectedAt) < WEB_DEVICE_IDLE_MS) return
    this.webProbe = { peer: options.peer, started: now }
    // Probe the device through the relay even when Bluetooth is connected.
    // Authenticated traffic cancels the probe; the watchdog also bounds a stalled send.
    void this.getRpc(this.relay, options.peer)
      .call('echo', { message: crypto.randomUUID() }, WEB_PROBE_TIMEOUT_MS)
      .catch(() => {})
  }

  connectBluetooth = async ({ pick, peer, startPairing = false }: BluetoothConnectOptions) => {
    if (this.bleConnecting) throw new Error('Bluetooth is busy connecting. Try again in a moment.')
    this.bleConnecting = true
    const transport = await this.createBluetooth((receive) => new AsiusBluetoothTransport(receive, undefined, startPairing ? { isKnownPeer: (key) => !!this.peers[key] } : undefined))
    transport.transport.onstatechange = (state) => {
      if (!state.connected) transport.disconnected()
      const key = state.peer ?? peer
      const authorized = !!key && this.bluetooth.get(key) === transport && transport.connected
      this.ontransportchange?.({ ...state, peer: key, connected: authorized, connecting: state.connecting || (state.connected && !authorized) })
    }
    try {
      const deviceId = peer && this.options?.bluetoothDevices[peer]
      if (!pick && !deviceId) throw new Error('No saved Bluetooth device for this Asius v0')
      const publicKey = pick ? await transport.pick() : await transport.reconnect(deviceId as string)
      if (peer && publicKey !== peer) throw new Error('Select the Bluetooth device that matches this device.')
      if (!transport.deviceId) throw new Error('Bluetooth device identifier is missing')
      if (startPairing) {
        await new Promise<AppPeer>((resolve, reject) => {
          const id = crypto.randomUUID()
          const timer = setTimeout(() => {
            this.pairing.delete(publicKey)
            reject(new Error('The device did not confirm Bluetooth pairing.'))
          }, 20000)
          this.pairing.set(publicKey, {
            resolve: (value) => {
              clearTimeout(timer)
              this.pairing.delete(publicKey)
              resolve(value)
            },
            reject: (error) => {
              clearTimeout(timer)
              this.pairing.delete(publicKey)
              reject(error)
            },
          })
          void this.sendBlePairRequest(transport, id).then(
            (sent) => {
              if (!sent) this.pairing.get(publicKey)?.reject(new Error('Could not send the Bluetooth pairing request'))
            },
            (error) => this.pairing.get(publicKey)?.reject(error),
          )
        })
      } else {
        if (!this.peers[publicKey]) throw new Error('This device has been forgotten. Pair it again to reconnect.')
        await this.startBleSession(transport)
      }
      this.attachTransport(transport)
      this.ontransportchange?.({ kind: 'bluetooth', peer: publicKey, connected: true, connecting: false })
      return { publicKey, deviceId: transport.deviceId }
    } catch (error) {
      await transport.close()
      this.ontransportchange?.({ kind: 'bluetooth', peer: transport.peer ?? peer, connected: false, connecting: false, error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      this.bleConnecting = false
    }
  }

  peers: Record<string, AppPeer>
  onmessage?: (message: string, from: string) => void
  onevent?: EventListener
  onpair?: (peer: AppPeer) => void
  onblepairerror?: (error: { from: string; id?: string; error: DeviceRpcError }) => void
  onblelatency?: (peer: string, milliseconds: number) => void
  ontransportchange?: (state: TransportState) => void
  onpeeractivity?: (kind: TransportKind, peer: string) => void
  onerror?: (error: string) => void

  private bluetooth = new Map<string, BluetoothClient>()
  private events = new Set<EventListener>()
  private liveStates = new LiveStateDecoder()
  private liveTiming = new LiveStateTiming()
  private navigationProxy = new NavigationProxy({
    callMethod: (peer, method, params) => (this.peers[peer] ? this.callMethod(peer, method, params) : Promise.reject(new Error('Unknown device'))),
  })
  private handlers = new Map<string, RpcHandler>()
  private rpc = new Map<string, ReturnType<typeof deviceRpc>>()
  private clockSyncs = new Map<string, number>()
  private blePings = new Map<string, { id: string; sentAt: number }>()
  private pairing = new Map<string, { resolve: (peer: AppPeer) => void; reject: (error: Error) => void }>()

  private constructor(
    readonly relay: RelayClient,
    readonly identity: WebIdentity,
    peers: Record<string, AppPeer> = {},
  ) {
    this.peers = Object.fromEntries(Object.entries(peers).map(([publicKey, peer]) => [publicKey, { publicKey, label: peer.label, createdAt: peer.createdAt, deviceType: peer.deviceType, role: peer.role }]))
    this.listen(relay, 'web')
    relay.onclose = (peer) => {
      if (this.webProbe?.peer === peer) this.webProbe = undefined
      this.webActivity.delete(peer)
      for (const [key, api] of [...this.rpc].reverse()) {
        if (key !== `web:${peer}`) continue
        api.close()
        this.rpc.delete(key)
      }
      if (this.options?.peer === peer) this.ontransportchange?.({ kind: 'web', connected: false, connecting: false })
    }
  }

  static fromIdentity = (identity: WebIdentity, peers: Record<string, AppPeer> = {}) => new WebAppClient(new RelayClient(identity), identity, peers)
  static fromRandomKeys = async () => WebAppClient.fromIdentity(await createStorageIdentity())

  get publicKey() {
    return this.relay.publicKey
  }

  get ws() {
    return this.relay.ws
  }

  get label() {
    return appLabel()
  }

  connect = async (url: string) => {
    if (!url) throw new Error('Relay is disabled. Use Bluetooth.')
    this.relayUrl = url
    await this.relay.connect(url, this.options?.peer || undefined)
    this.webConnectedAt = performance.now()
    this.webActivity.clear()
    // Devices publish only after the app proves possession of fresh session keys.
    const peer = this.options?.peer
    if (peer && this.peers[peer]) void this.sendEvent(peer, 'session', undefined, 'web').catch((error) => this.onerror?.(error.message))
  }

  openRelayRoom = async (peer: string, invitation?: string, handoff = false) => {
    await this.relay.connect(this.options?.relay ?? this.relayUrl)
    await this.relay.openRoom(peer, invitation, handoff)
  }
  closeRelayRoom = (peer: string) => this.relay.closeRoom(peer)

  createBluetooth = async (factory: BluetoothTransportFactory) => {
    const client = new BluetoothClient(this.identity, factory)
    this.listen(client, 'bluetooth')
    return client
  }

  attachTransport = (client: BluetoothClient) => {
    if (!client.peer) throw new Error('Bluetooth device identity is missing')
    const previous = this.bluetooth.get(client.peer)
    if (previous && previous !== client) {
      void previous.close()
      const key = `bluetooth:${client.peer}`
      this.rpc.get(key)?.close()
      this.rpc.delete(key)
    }
    this.bluetooth.set(client.peer, client)
  }

  transportConnected = (kind: TransportKind, peer?: string) => (kind === 'web' ? (peer ? this.relay.connectedTo(peer) : this.relay.connected) : !!peer && this.bluetooth.get(peer)?.connected === true)

  sendText = (to: string, text: string, preferred?: TransportKind) => {
    const bluetooth = this.bluetooth.get(to)
    if (preferred !== 'web' && bluetooth?.connected) return bluetooth.sendText(to, text)
    if (preferred !== 'bluetooth') return this.relay.sendText(to, text)
    return Promise.resolve(false)
  }

  sendEvent = (to: string, name: string, payload?: unknown, preferred?: TransportKind) => this.sendText(to, JSON.stringify({ type: 'event', name, payload }), preferred)

  subscribeEvents = (listener: EventListener) => {
    this.events.add(listener)
    return () => this.events.delete(listener)
  }

  sendPairRequest = (to: string, pairToken: string) => this.sendText(to, JSON.stringify({ type: 'pair-request', publicKey: this.publicKey, storagePublicKey: this.identity.storagePublicKey, pairToken, label: this.label }), 'web')

  sendBlePairRequest = (transport: BluetoothClient, id: string) =>
    transport.sendText(transport.peer!, JSON.stringify({ type: 'ble-pair-request', publicKey: this.publicKey, storagePublicKey: this.identity.storagePublicKey, id, label: this.label }))

  startBleSession = (transport: BluetoothClient) =>
    new Promise<void>((resolve, reject) => {
      const id = crypto.randomUUID()
      const previous = transport.onmessage
      const finish = (error?: Error) => {
        clearTimeout(timer)
        if (transport.onmessage === receive) transport.onmessage = previous
        if (error) reject(error)
        else resolve()
      }
      const receive = (text: string, from: string) => {
        const body = parseJSON(text)
        if (from === transport.peer && body?.id === id) {
          if (body.type === 'ble-session' && body.ready === true) return finish()
          if (body.type === 'ble-error') return finish(rpcError(body.error) ?? new Error('Bluetooth authorization failed'))
        }
        previous?.(text, from)
      }
      const timer = setTimeout(() => finish(new Error('The device did not authorize the Bluetooth connection')), 10000)
      transport.onmessage = receive
      void transport
        .sendText(transport.peer!, JSON.stringify({ type: 'ble-session', id }))
        .then((sent) => {
          if (!sent) finish(new Error('Could not start the Bluetooth session'))
        })
        .catch((error) => finish(error instanceof Error ? error : new Error(String(error))))
    })

  sendBlePing = async (to: string) => {
    const id = crypto.randomUUID()
    this.blePings.set(to, { id, sentAt: performance.now() })
    const sent = await this.sendText(to, JSON.stringify({ type: 'ble-ping', id }), 'bluetooth')
    if (!sent && this.blePings.get(to)?.id === id) this.blePings.delete(to)
    return sent
  }

  authenticatedRequest = async (service: AuthService, path: string, options: AuthRequest = {}) =>
    fetch(serviceUrl(service, path, options.method ?? 'GET', options.storageOrigin), {
      method: options.method ?? 'GET',
      body: options.body,
      signal: options.signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { authorization: await webAuthorization(this.identity, service, path, options), ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
    })

  unwrapRecordingKey = (document: AccessDocument, keyId: string) => unwrapAccessKey({ document, keyId, identity: this.identity })

  addPairingToken = async (token: string) => {
    const decoded = PairingToken.safeParse(decodeJWT(token))
    if (!decoded.success) return undefined
    const verified = PairingToken.safeParse(await verifyPairingInvitation(token, decoded.data.to))
    if (!verified.success) return undefined
    const peer = { publicKey: verified.data.to }
    return { ...peer, pairToken: token }
  }

  pair = async (token: string, signal?: AbortSignal) => {
    const peer = await this.addPairingToken(token)
    if (!peer) throw new Error('The pairing link is invalid or expired')
    if (signal?.aborted) throw new Error('Pairing cancelled')
    await this.openRelayRoom(peer.publicKey, decodeJWT(peer.pairToken).jti)
    if (signal?.aborted) {
      this.closeRelayRoom(peer.publicKey)
      throw new Error('Pairing cancelled')
    }
    if (this.pairing.has(peer.publicKey)) throw new Error('Pairing is already in progress')
    return new Promise<AppPeer>((resolve, reject) => {
      const cancel = () => this.pairing.get(peer.publicKey)?.reject(new Error('Pairing cancelled'))
      const cleanup = () => {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', cancel)
        this.pairing.delete(peer.publicKey)
      }
      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error('The device did not confirm pairing. Check that it is online and try again.'))
      }, 20_000)
      this.pairing.set(peer.publicKey, {
        resolve: (confirmed) => {
          cleanup()
          resolve(confirmed)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      })
      signal?.addEventListener('abort', cancel, { once: true })
      void this.sendPairRequest(peer.publicKey, peer.pairToken)
        .then((sent) => {
          if (!sent) this.pairing.get(peer.publicKey)?.reject(new Error('Could not send the pairing request'))
        })
        .catch((error) => this.pairing.get(peer.publicKey)?.reject(error))
    })
  }

  removePeer = (publicKey: string) => {
    if (!this.peers[publicKey]) return false
    delete this.peers[publicKey]
    this.relay.closeRoom(publicKey)
    this.clockSyncs.delete(publicKey)
    this.blePings.delete(publicKey)
    for (const kind of ['web', 'bluetooth']) {
      const key = `${kind}:${publicKey}`
      this.rpc.get(key)?.close()
      this.rpc.delete(key)
    }
    const bluetooth = this.bluetooth.get(publicKey)
    if (bluetooth) void bluetooth.close()
    this.bluetooth.delete(publicKey)
    return true
  }

  callMethod = (to: string, method: string, params?: unknown, timeout = 10_000) => {
    if (!(method in DEVICE_METHODS)) return Promise.reject(new Error(`Unknown device method: ${method}`))
    const networkOnly = method === 'startStream' && !(typeof params === 'object' && params !== null && 'lease' in params && typeof (params as { lease?: unknown }).lease === 'string')
    if (networkOnly && !this.transportConnected('web')) return Promise.reject(new Error('Connect to the internet to watch live video.'))
    const transport = !networkOnly && this.bluetooth.get(to)?.connected ? this.bluetooth.get(to)! : this.relay
    const api = this.getRpc(transport, to)
    return (api.call as (method: DeviceMethod, params?: unknown, timeout?: number) => Promise<unknown>)(method as DeviceMethod, params, timeout)
  }

  private getRpc = (transport: TransportClient, to: string) => {
    const key = `${transport === this.relay ? 'web' : 'bluetooth'}:${to}`
    let api = this.rpc.get(key)
    if (!api) {
      api = deviceRpc(transport, to)
      this.rpc.set(key, api)
    }
    return api
  }

  private syncClock = async (peer: string) => {
    if (!this.peers[peer]) return
    const now = performance.now()
    if (now - (this.clockSyncs.get(peer) ?? -Infinity) < 60_000) return
    this.clockSyncs.set(peer, now)
    try {
      const { challenge } = (await this.callMethod(peer, 'getTimeChallenge')) as { challenge: string }
      await this.callMethod(peer, 'syncTime', { challenge, unixTimeMs: Date.now() })
    } catch {
      // Time sync is best effort. The next live message retries after a minute.
    }
  }

  addMethod = (method: string, handler: RpcHandler) => this.handlers.set(method, handler)
  removeMethod = (method: string) => this.handlers.delete(method)

  exportState = (): AppClientState => ({ publicKey: this.publicKey, peers: this.peers })

  close = (kind?: TransportKind) => {
    if (!kind) {
      clearInterval(this.timer)
      clearInterval(this.webHealthTimer)
      this.timer = undefined
      this.webHealthTimer = undefined
      this.options = undefined
      if (typeof window !== 'undefined') window.removeEventListener('online', this.resumeNetwork)
    }
    if (kind !== 'bluetooth') {
      for (const pending of this.pairing.values()) pending.reject(new Error('Network connection closed during pairing'))
      this.relay.close()
    }
    if (kind !== 'web') {
      for (const client of this.bluetooth.values()) void client.close()
      this.bluetooth.clear()
    }
    for (const [key, api] of [...this.rpc].reverse()) {
      if (!kind || key.startsWith(`${kind}:`)) {
        api.close()
        this.rpc.delete(key)
      }
    }
  }

  private listen = (client: TransportClient, kind: TransportKind) => {
    client.onerror = (error) => this.onerror?.(error)
    client.onactivity = (peer) => {
      if (kind === 'web' && this.peers[peer]) {
        this.webActivity.set(peer, performance.now())
        if (this.webProbe?.peer === peer) this.webProbe = undefined
      }
    }
    client.onmessage = (message, from) => void this.receive(message, from, kind)
  }

  private receive = async (text: string, from: string, kind: TransportKind) => {
    this.onpeeractivity?.(kind, from)
    void this.syncClock(from)
    const body = parseJSON(text)

    const pairResponse = PairResponse.safeParse(body)
    if (pairResponse.success && pairResponse.data.publicKey === from) {
      // A cancelled or expired network pairing must not save a late response.
      if (kind === 'web' && !this.pairing.has(from)) return
      const peer = { publicKey: from, deviceType: pairResponse.data.deviceType, label: pairResponse.data.name?.trim() || deviceModelName(pairResponse.data.deviceType), role: pairResponse.data.role }
      this.peers[from] = { ...this.peers[from], ...peer }
      if (peer.role !== 'storage') void this.syncClock(from)
      this.pairing.get(from)?.resolve(this.peers[from])
      return this.onpair?.(this.peers[from])
    }

    const bleError = BleError.safeParse(body)
    if (bleError.success) {
      const error = rpcError(bleError.data.error)!
      this.pairing.get(from)?.reject(error)
      return this.onblepairerror?.({ from, id: bleError.data.id ?? undefined, error })
    }

    const blePong = BlePong.safeParse(body)
    const ping = this.blePings.get(from)
    if (blePong.success && ping?.id === blePong.data.id) {
      this.blePings.delete(from)
      return this.onblelatency?.(from, Math.round(performance.now() - ping.sentAt))
    }

    const event = Event.safeParse(body)
    if (event.success) {
      if (event.data.name === 'liveState') {
        if (!this.peers[from]) return
        const state = this.liveStates.receive(from, kind ?? 'web', event.data.payload)
        if (!state) return
        event.data.payload = { ...state, receivedAt: this.liveTiming.receivedAt(from, state.bootId, state.sampledAt) }
        this.navigationProxy.update(from, state.navigationRequests)
      }
      for (const listener of this.events) listener(event.data.name, event.data.payload, from)
      return this.onevent?.(event.data.name, event.data.payload, from)
    }

    if (body && typeof body === 'object' && 'method' in body && 'id' in body && typeof body.method === 'string') {
      const id = body.id
      const handler = this.handlers.get(body.method)
      let response: unknown
      try {
        response = handler ? { jsonrpc: '2.0', id, result: await handler('params' in body ? body.params : undefined, from) } : { jsonrpc: '2.0', id, error: { code: -32601, message: `method ${body.method} not found` } }
      } catch (error) {
        response = { jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }
      }
      await this.sendText(from, JSON.stringify(response), kind)
      return
    }

    this.onmessage?.(text, from)
  }
}
