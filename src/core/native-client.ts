import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { decodeJWT, PairingToken } from '../device/helpers.ts'
import { DEVICE_METHODS, type DeviceMethod } from '../device-methods.ts'
import type { AppClient } from '../app-client.ts'
import type { AppClientState, AppPeer, BluetoothConnectOptions, EventListener, RpcHandler, SessionOptions, TransportKind, TransportState } from './types.ts'
import type { AuthService, AuthRequest } from './types.ts'
import { fromBase64Url } from '../device/encoding.ts'
import type { AccessDocument } from '../storage/schema.ts'
import { serverUrls, type ServerUrls } from '../server-urls.ts'
import { DeviceRpcError, rpcError } from '../device-errors.ts'

type Snapshot = AppClientState & { publicKey: string; selected?: string; bluetoothDevices: Record<string, string>; web: TransportState; bluetooth: TransportState; events: SessionEvent[] }
type SessionEvent = { type: string; name?: string; payload?: unknown; from?: string; peer?: AppPeer | string; kind?: TransportKind; text?: string; message?: string; code?: number | null; receivedAt?: number; milliseconds?: number } & Partial<Snapshot>
type Identity = { identity: string }
const native = registerPlugin<{
  hasIdentity(): Promise<{ exists: boolean }>
  initialize(options: { reset?: boolean; serverUrls: ServerUrls }): Promise<Snapshot>
  snapshot(options: Identity): Promise<Snapshot>
  configure(options: Identity & { options: SessionOptions & { selectPeer: boolean } }): Promise<void>
  persist(options: Identity & { peers: Record<string, AppPeer> }): Promise<void>
  connect(options: Identity & { url: string }): Promise<void>
  relayRoom(options: Identity & { peer: string; invitation?: string; handoff?: boolean; close?: boolean }): Promise<void>
  connectBluetooth(options: Identity & BluetoothConnectOptions): Promise<{ publicKey: string; deviceId: string }>
  request(options: Identity & { peer: string; method: string; params?: unknown; timeout: number }): Promise<{ result: unknown }>
  send(options: Identity & { peer: string; text: string; preferred?: TransportKind }): Promise<{ sent: boolean }>
  authenticatedRequest(options: Identity & { service: AuthService; path: string; method: string; body?: string; storageOrigin?: string }): Promise<{ status: number; headers: Record<string, string>; body: string }>
  unwrapRecordingKey(options: Identity & { document: AccessDocument; keyId: string }): Promise<{ key: string }>
  pair(options: Identity & { token: string }): Promise<{ peer: AppPeer }>
  cancelPair(options: Identity & { peer: string }): Promise<void>
  forget(options: Identity & { peer: string }): Promise<void>
  close(options: Identity & { kind?: TransportKind }): Promise<void>
  addListener(event: 'session', listener: (event: SessionEvent) => void): Promise<PluginListenerHandle>
}>('DeviceSession')

/** Typed UI adapter. Authentication, RPCs, retries and Bluetooth run in Kotlin or Swift. */
export class NativeClient implements AppClient {
  readonly native = true
  readonly label = Capacitor.getPlatform() === 'ios' ? 'iOS app' : 'Android app'
  peers: Record<string, AppPeer>
  selectedPeer?: string
  private uiPeer?: string
  onselectionchange?: AppClient['onselectionchange']
  readonly publicKey: string
  private web: TransportState
  private bluetooth: TransportState
  private listeners = new Set<EventListener>()
  private handlers = new Map<string, RpcHandler>()
  private subscription?: PluginListenerHandle
  private closed = false
  private eventTimes = new Map<string, number>()
  private operations = Promise.resolve()
  onmessage?: AppClient['onmessage']
  onevent?: AppClient['onevent']
  onpair?: AppClient['onpair']
  onblepairerror?: AppClient['onblepairerror']
  onblelatency?: AppClient['onblelatency']
  ontransportchange?: AppClient['ontransportchange']
  onpeeractivity?: AppClient['onpeeractivity']
  onerror?: AppClient['onerror']

  private constructor(
    state: Snapshot,
    private readonly bridge: typeof native,
  ) {
    this.publicKey = state.publicKey
    this.peers = state.peers ?? {}
    this.selectedPeer = state.selected
    this.web = state.web
    this.bluetooth = state.bluetooth
  }
  static async hasIdentity() {
    return (await native.hasIdentity()).exists
  }
  static async load(reset = false, bridge: typeof native = native) {
    const client = new NativeClient(await bridge.initialize({ reset, serverUrls }), bridge)
    client.subscription = await bridge.addListener('session', (event) => client.receive(event))
    return client
  }
  private get identity() {
    return { identity: this.publicKey }
  }
  private receive = (event: SessionEvent) => {
    if (this.closed) return
    if (event.type === 'snapshot') {
      if (event.publicKey !== this.publicKey) return
      this.peers = event.peers ?? this.peers
      if (event.selected && this.peers[event.selected] && event.selected !== this.selectedPeer) {
        this.selectedPeer = event.selected
        this.onselectionchange?.(event.selected)
      }
      if (event.web) this.updateTransport(event.web)
      if (event.bluetooth) this.updateTransport(event.bluetooth)
      for (const value of event.events ?? []) this.receive({ ...value, type: 'event' })
    } else if (event.type === 'transport') this.updateTransport(event as unknown as TransportState)
    else if (event.type === 'paired' && typeof event.peer === 'object') {
      this.peers[event.peer.publicKey] = event.peer
      this.onpair?.(event.peer)
    } else if (event.type === 'bleLatency' && typeof event.peer === 'string' && typeof event.milliseconds === 'number') this.onblelatency?.(event.peer, event.milliseconds)
    else if (event.type === 'activity' && event.kind && typeof event.peer === 'string') this.onpeeractivity?.(event.kind, event.peer)
    else if (event.type === 'event' && event.name && event.from) {
      if (event.name === 'liveState' && event.receivedAt) {
        if (event.receivedAt <= (this.eventTimes.get(event.from) ?? 0)) return
        this.eventTimes.set(event.from, event.receivedAt)
      }
      for (const listener of this.listeners) listener(event.name, event.payload, event.from)
      this.onevent?.(event.name, event.payload, event.from)
    } else if (event.type === 'message' && event.text && event.from) {
      void this.receiveMessage(event.text, event.from, event.kind).catch((error) => this.onerror?.(String(error)))
    } else if (event.type === 'pairError' && event.from) this.onblepairerror?.({ from: event.from, error: new DeviceRpcError(event.message ?? 'Bluetooth pairing failed', typeof event.code === 'number' ? event.code : undefined) })
    else if (event.type === 'error') this.onerror?.(event.message ?? 'Native session error')
  }
  private updateTransport(state: TransportState) {
    if (state.kind === 'web') this.web = state
    else this.bluetooth = state
    this.ontransportchange?.(state)
  }
  private async receiveMessage(text: string, from: string, kind?: TransportKind) {
    let body: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.onmessage?.(text, from)
        return
      }
      body = parsed as Record<string, unknown>
    } catch {
      this.onmessage?.(text, from)
      return
    }
    if (typeof body.method === 'string' && body.id !== undefined) {
      const handler = this.handlers.get(body.method)
      let response: unknown
      try {
        response = handler ? { jsonrpc: '2.0', id: body.id, result: await handler(body.params, from) } : { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }
      } catch (error) {
        response = { jsonrpc: '2.0', id: body.id, error: { code: -32000, message: String(error) } }
      }
      await this.sendText(from, JSON.stringify(response), kind)
    } else this.onmessage?.(text, from)
  }
  configure = (options: SessionOptions) => {
    // Activity changes must not undo a selection made by Android Auto.
    const selectPeer = options.peer !== this.uiPeer
    this.uiPeer = options.peer
    this.operations = this.operations
      .catch(() => {})
      .then(async () => {
        if (this.closed) {
          this.closed = false
          this.subscription = await this.bridge.addListener('session', this.receive)
        }
        await this.bridge.configure({ ...this.identity, options: { ...options, selectPeer } })
      })
      .catch((error) => this.onerror?.(String(error)))
  }
  persist = () => {
    this.operations = this.operations.catch(() => {}).then(() => this.bridge.persist({ ...this.identity, peers: this.peers }))
    return this.operations
  }
  connect = (url: string) => this.bridge.connect({ ...this.identity, url })
  connectBluetooth = (options: BluetoothConnectOptions) =>
    this.bridge.connectBluetooth({ ...this.identity, ...options }).catch((error: unknown) => {
      throw rpcError((error as { data?: { rpc?: unknown } })?.data?.rpc) ?? error
    })
  transportConnected = (kind: TransportKind, peer?: string) => (kind === 'web' ? this.web.connected : this.bluetooth.connected && (peer ? this.bluetooth.peer === peer : !!this.bluetooth.peer))
  sendText = async (to: string, text: string, preferred?: TransportKind) => (await this.bridge.send({ ...this.identity, peer: to, text, preferred })).sent
  sendEvent = (to: string, name: string, payload?: unknown, preferred?: TransportKind) => this.sendText(to, JSON.stringify({ type: 'event', name, payload }), preferred)

  openRelayRoom = (peer: string, invitation?: string, handoff = false) => this.bridge.relayRoom({ ...this.identity, peer, invitation, handoff })
  closeRelayRoom = (peer: string) => {
    void this.bridge.relayRoom({ ...this.identity, peer, close: true }).catch((error) => this.onerror?.(String(error)))
  }
  subscribeEvents = (listener: EventListener) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  sendBlePing = (peer: string) => this.sendText(peer, JSON.stringify({ type: 'ble-ping', id: crypto.randomUUID() }), 'bluetooth')
  authenticatedRequest = async (service: AuthService, path: string, options: AuthRequest = {}) => {
    options.signal?.throwIfAborted()
    const result = await this.bridge.authenticatedRequest({ ...this.identity, service, path, method: options.method ?? 'GET', body: options.body, storageOrigin: options.storageOrigin })
    options.signal?.throwIfAborted()
    return new Response(fromBase64Url(result.body) as Uint8Array<ArrayBuffer>, { status: result.status, headers: result.headers })
  }
  unwrapRecordingKey = async (access: AccessDocument, keyId: string) => fromBase64Url((await this.bridge.unwrapRecordingKey({ ...this.identity, document: access, keyId })).key)
  addPairingToken = async (token: string) => {
    const decoded = PairingToken.safeParse(decodeJWT(token))
    if (!decoded.success) return undefined
    // Post-quantum verification loads only when a pairing link arrives.
    const { verifyPairingInvitation } = await import('../device/session.ts')
    if (!PairingToken.safeParse(await verifyPairingInvitation(token, decoded.data.to)).success) return undefined
    return { publicKey: decoded.data.to, pairToken: token }
  }
  pair = async (token: string, signal?: AbortSignal) => {
    const peer = await this.addPairingToken(token)
    if (!peer) throw new Error('The pairing link is invalid or expired')
    if (signal?.aborted) throw new Error('Pairing cancelled')
    const cancel = () => {
      void this.bridge.cancelPair({ ...this.identity, peer: peer.publicKey })
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const result = await this.bridge.pair({ ...this.identity, token })
      this.peers[result.peer.publicKey] = result.peer
      return result.peer
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
  removePeer = (peer: string) => {
    if (!this.peers[peer]) return false
    delete this.peers[peer]
    this.operations = this.operations.catch(() => {}).then(() => this.bridge.forget({ ...this.identity, peer }))
    return true
  }
  callMethod = async (peer: string, method: string, params?: unknown, timeout = 10000) => {
    if (!(method in DEVICE_METHODS)) throw new Error(`Unknown device method: ${method}`)
    const schema = DEVICE_METHODS[method as DeviceMethod]
    const reply = await this.bridge.request({ ...this.identity, peer, method, params: schema.params.parse(params), timeout }).catch((error: unknown) => {
      // The native session passes the device's JSON-RPC error as data.rpc ({code, message, data}).
      throw rpcError((error as { data?: { rpc?: unknown } })?.data?.rpc) ?? error
    })
    return schema.result.parse(reply.result)
  }
  addMethod = (name: string, handler: RpcHandler) => this.handlers.set(name, handler)
  removeMethod = (name: string) => this.handlers.delete(name)
  // Existing encrypted recording playback still runs in the TypeScript UI.
  exportState = (): AppClientState => ({ publicKey: this.publicKey, peers: this.peers })
  close = (kind?: TransportKind) => {
    if (kind) {
      void this.bridge.close({ ...this.identity, kind })
      return
    }
    this.closed = true
    this.operations = this.operations
      .catch(() => {})
      .then(async () => {
        await this.subscription?.remove()
        this.subscription = undefined
      })
    // Detach the screen. The native runtime owns the session lifetime.
  }
}
