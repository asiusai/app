import { LiveStateDecoder } from './live-state.ts'
import { LiveStateTiming } from './live-state-timing.ts'
import { HttpProxy } from './http-proxy.ts'
import { RelayClient } from '../device/client.ts'
import { decodeJWT, PairingToken, parseJSON } from '../device/helpers.ts'
import { verifyPairingInvitation } from '../device/session.ts'
import type { WebIdentity } from './web-identity.ts'
import { createStorageIdentity } from '../storage/key-wrap.ts'
import { serviceUrl, webAuthorization } from './auth-request.ts'
import type { AppClient } from '../app-client.ts'
import type { AuthService, AuthRequest, AppPeer, AppClientState, TransportKind, TransportState, EventListener, RpcHandler, SessionOptions, BluetoothConnectOptions } from './types.ts'
import { unwrapAccessKey } from '../storage/crypto.ts'
import type { AccessDocument } from '../storage/schema.ts'
import { deviceRpc } from '../device/rpc.ts'
import { DEVICE_METHODS, PeerPermissions, type DeviceMethod } from '../device-methods.ts'
import { hasWritePermission, isStorageOnlyPeer } from '../access-roles.tsx'
import { z } from 'zod'
import { appLabel } from '../app-label.ts'
import type { DeviceRpcError } from '../device-errors.ts'
import { relayUrl, serverUrls } from '../server-urls.ts'
import { deviceModelName } from './device-model.ts'

const PairResponse = z.object({
  type: z.literal('pair-response'),
  publicKey: z.string(),
  deviceType: z.string().optional(),
  name: z.string().optional(),
  permissions: PeerPermissions.optional(),
})
const Event = z.object({ type: z.literal('event'), name: z.string(), payload: z.unknown().optional() })
const WEB_DEVICE_IDLE_MS = 5000
const WEB_PROBE_TIMEOUT_MS = 3000

/** Browser relay-only session. Bluetooth is supported only in the native iOS and Android apps. */
export class WebAppClient implements AppClient {
  readonly native = false
  private options?: SessionOptions
  private timer?: ReturnType<typeof setInterval>
  private webHealthTimer?: ReturnType<typeof setInterval>
  private webConnecting = false
  private webConnectedAt = 0
  private webActivity = new Map<string, number>()
  private webProbe?: { peer: string; started: number }
  private relayUrl = relayUrl(serverUrls.api)

  configure = (options: SessionOptions) => {
    if (this.options?.peer && this.options.peer !== options.peer) this.relay.closeRoom(this.options.peer)
    if (!options.relay || (this.options && this.options.relay !== options.relay)) this.close('web')
    this.options = options
    // QR pairing can open the device room before the UI selects that device.
    if (options.peer && this.peers[options.peer] && !isStorageOnlyPeer(this.peers[options.peer]) && this.relay.connectedTo(options.peer)) {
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
    const storageOnly = !!options.peer && isStorageOnlyPeer(this.peers[options.peer])
    if (options.active && !storageOnly && options.relay && options.peer && !this.transportConnected('web', options.peer) && !this.webConnecting && (typeof navigator === 'undefined' || navigator.onLine)) {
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
  }

  private checkWebHealth = () => {
    const options = this.options
    if (!options?.active || options.pairing || this.pairing.size || !this.peers[options.peer] || isStorageOnlyPeer(this.peers[options.peer]) || !this.transportConnected('web', options.peer)) {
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
    // Authenticated traffic cancels the probe; the watchdog also bounds a stalled send.
    void this.getRpc(options.peer)
      .call('echo', { message: crypto.randomUUID() }, WEB_PROBE_TIMEOUT_MS)
      .catch(() => {})
  }

  connectBluetooth = async (_options: BluetoothConnectOptions): Promise<{ publicKey: string; deviceId: string }> => {
    throw new Error('Bluetooth requires the Asius iOS or Android app.')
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

  private events = new Set<EventListener>()
  private liveStates = new LiveStateDecoder()
  private liveTiming = new LiveStateTiming()
  private httpProxy = new HttpProxy({
    callMethod: (peer, method, params) => (this.peers[peer] ? this.callMethod(peer, method, params) : Promise.reject(new Error('Unknown device'))),
  })
  private handlers = new Map<string, RpcHandler>()
  private rpc = new Map<string, ReturnType<typeof deviceRpc>>()
  private clockSyncs = new Map<string, number>()
  private pairing = new Map<string, { resolve: (peer: AppPeer) => void; reject: (error: Error) => void }>()

  private constructor(
    readonly relay: RelayClient,
    readonly identity: WebIdentity,
    peers: Record<string, AppPeer> = {},
  ) {
    this.peers = Object.fromEntries(Object.entries(peers).map(([publicKey, peer]) => [publicKey, { publicKey, label: peer.label, createdAt: peer.createdAt, deviceType: peer.deviceType, permissions: peer.permissions }]))
    this.listen(relay)
    relay.onclose = (peer) => {
      if (this.webProbe?.peer === peer) this.webProbe = undefined
      this.webActivity.delete(peer)
      const key = `web:${peer}`
      this.rpc.get(key)?.close()
      this.rpc.delete(key)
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
    if (!url) throw new Error('Relay is disabled. Use the iOS or Android app for Bluetooth.')
    this.relayUrl = url
    const peer = this.options?.peer && !isStorageOnlyPeer(this.peers[this.options.peer]) ? this.options.peer : undefined
    await this.relay.connect(url, peer)
    this.webConnectedAt = performance.now()
    this.webActivity.clear()
    // Devices publish only after the app proves possession of fresh session keys.
    if (peer && this.peers[peer]) void this.sendEvent(peer, 'session', undefined, 'web').catch((error) => this.onerror?.(error.message))
  }

  openRelayRoom = async (peer: string, invitation?: string, handoff = false) => {
    await this.relay.connect(this.options?.relay ?? this.relayUrl)
    await this.relay.openRoom(peer, invitation, handoff)
  }
  closeRelayRoom = (peer: string) => this.relay.closeRoom(peer)

  transportConnected = (kind: TransportKind, peer?: string) => kind === 'web' && (peer ? this.relay.connectedTo(peer) : this.relay.connected)

  sendText = (to: string, text: string, preferred?: TransportKind) => (preferred === 'bluetooth' ? Promise.resolve(false) : this.relay.sendText(to, text))

  sendEvent = (to: string, name: string, payload?: unknown, preferred?: TransportKind) => this.sendText(to, JSON.stringify({ type: 'event', name, payload }), preferred)

  subscribeEvents = (listener: EventListener) => {
    this.events.add(listener)
    return () => this.events.delete(listener)
  }

  sendPairRequest = (to: string, pairToken: string) => this.sendText(to, JSON.stringify({ type: 'pair-request', publicKey: this.publicKey, storagePublicKey: this.identity.storagePublicKey, pairToken, label: this.label }), 'web')

  sendBlePing = async (_to: string) => false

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
    const key = `web:${publicKey}`
    this.rpc.get(key)?.close()
    this.rpc.delete(key)
    return true
  }

  callMethod = (to: string, method: string, params?: unknown, timeout = 10_000) => {
    if (!(method in DEVICE_METHODS)) return Promise.reject(new Error(`Unknown device method: ${method}`))
    const networkOnly = method === 'startStream' && !(typeof params === 'object' && params !== null && 'lease' in params && typeof (params as { lease?: unknown }).lease === 'string')
    if (networkOnly && !this.transportConnected('web', to)) return Promise.reject(new Error('Connect to the internet to watch live video.'))
    const api = this.getRpc(to)
    return (api.call as (method: DeviceMethod, params?: unknown, timeout?: number) => Promise<unknown>)(method as DeviceMethod, params, timeout)
  }

  private getRpc = (to: string) => {
    const key = `web:${to}`
    let api = this.rpc.get(key)
    if (!api) {
      api = deviceRpc(this.relay, to)
      this.rpc.set(key, api)
    }
    return api
  }

  /** Only write peers sync the device clock and serve device HTTP requests (VamOS docs/vamosd.md, "Permissions"). */
  private hasWriteRole = (peer: string) => hasWritePermission(this.peers[peer])

  private syncClock = async (peer: string) => {
    if (!this.hasWriteRole(peer)) return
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
    if (kind === 'bluetooth') return
    for (const pending of this.pairing.values()) pending.reject(new Error('Network connection closed during pairing'))
    this.relay.close()
    for (const [key, api] of [...this.rpc].reverse()) {
      api.close()
      this.rpc.delete(key)
    }
  }

  private listen = (client: RelayClient) => {
    client.onerror = (error) => this.onerror?.(error)
    client.onactivity = (peer) => {
      if (this.peers[peer]) {
        this.webActivity.set(peer, performance.now())
        if (this.webProbe?.peer === peer) this.webProbe = undefined
      }
    }
    client.onmessage = (message, from) => void this.receive(message, from)
  }

  private receive = async (text: string, from: string) => {
    this.onpeeractivity?.('web', from)
    void this.syncClock(from)
    const body = parseJSON(text)

    const pairResponse = PairResponse.safeParse(body)
    if (pairResponse.success && pairResponse.data.publicKey === from) {
      // Never accept an unsolicited, cancelled, or expired pairing response.
      if (!this.pairing.has(from)) return
      const peer = { publicKey: from, deviceType: pairResponse.data.deviceType, label: pairResponse.data.name?.trim() || deviceModelName(pairResponse.data.deviceType), permissions: pairResponse.data.permissions }
      this.peers[from] = { ...this.peers[from], ...peer }
      if (!isStorageOnlyPeer(peer)) void this.syncClock(from)
      this.pairing.get(from)?.resolve(this.peers[from])
      return this.onpair?.(this.peers[from])
    }

    const event = Event.safeParse(body)
    if (event.success) {
      if (event.data.name === 'liveState') {
        if (!this.peers[from]) return
        const state = this.liveStates.receive(from, 'web', event.data.payload)
        if (!state) return
        event.data.payload = { ...state, receivedAt: this.liveTiming.receivedAt(from, state.bootId, state.sampledAt) }
        if (this.hasWriteRole(from)) this.httpProxy.update(from, state.httpRequests)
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
      await this.sendText(from, JSON.stringify(response), 'web')
      return
    }

    this.onmessage?.(text, from)
  }
}
