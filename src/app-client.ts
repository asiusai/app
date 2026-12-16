// UI-facing session contract. Platform implementations own transports and RPCs.
import type { AppPeer, AppClientState, TransportKind, TransportState, EventListener, RpcHandler, SessionOptions, BluetoothConnectOptions } from './core/types.ts'
import type { AuthService, AuthRequest } from './core/types.ts'
import type { AccessDocument } from './storage/schema.ts'
import type { DeviceRpcError } from './device-errors.ts'
export type { AppPeer, AppClientState, TransportKind, TransportState } from './core/types.ts'
export { deviceModelName } from './core/device-model.ts'

export interface AppClient {
  readonly publicKey: string
  readonly label: string
  readonly native: boolean
  peers: Record<string, AppPeer>
  readonly selectedPeer?: string
  onselectionchange?: (peer: string) => void
  onmessage?: (message: string, from: string) => void
  onevent?: EventListener
  onpair?: (peer: AppPeer) => void
  onblepairerror?: (error: { from: string; id?: string; error: DeviceRpcError }) => void
  onblelatency?: (peer: string, milliseconds: number) => void
  ontransportchange?: (state: TransportState) => void
  onpeeractivity?: (kind: TransportKind, peer: string) => void
  onerror?: (error: string) => void
  configure(options: SessionOptions): void
  connect(url: string): Promise<void>
  openRelayRoom(peer: string, invitation?: string, handoff?: boolean): Promise<void>
  closeRelayRoom(peer: string): void
  connectBluetooth(options: BluetoothConnectOptions): Promise<{ publicKey: string; deviceId: string }>
  transportConnected(kind: TransportKind, peer?: string): boolean
  sendText(to: string, text: string, preferred?: TransportKind): Promise<boolean>
  sendEvent(to: string, name: string, payload?: unknown, preferred?: TransportKind): Promise<boolean>
  subscribeEvents(listener: EventListener): () => void
  sendBlePing(to: string): Promise<boolean>
  authenticatedRequest(service: AuthService, path: string, options?: AuthRequest): Promise<Response>
  unwrapRecordingKey(access: AccessDocument, keyId: string): Promise<Uint8Array>
  addPairingToken(token: string): Promise<{ publicKey: string; pairToken: string } | undefined>
  pair(token: string, signal?: AbortSignal): Promise<AppPeer>
  removePeer(publicKey: string): boolean
  callMethod(to: string, method: string, params?: unknown, timeout?: number): Promise<unknown>
  addMethod(method: string, handler: RpcHandler): unknown
  removeMethod(method: string): unknown
  exportState(): AppClientState
  persist?(): Promise<void>
  close(kind?: TransportKind): void
}
