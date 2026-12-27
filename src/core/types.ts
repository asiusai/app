import type { PeerPermissions } from '../device-methods.ts'

/** permissions: this app's permissions on the device. A storage-only peer (read=false) reads recordings only and never connects. */
export type AppPeer = { publicKey: string; label?: string; createdAt?: number; deviceType?: string; permissions?: PeerPermissions }
export type AppClientState = { publicKey: string; peers?: Record<string, AppPeer> }
export type TransportKind = 'web' | 'bluetooth'
export type TransportState = { kind: TransportKind; connected: boolean; connecting: boolean; peer?: string; error?: string; errorDetail?: string }
export type EventListener = (name: string, payload: unknown, from: string) => void
export type RpcHandler = (params: unknown, from: string) => unknown | Promise<unknown>

export type SessionOptions = { peer: string; bluetoothDevices: Record<string, string>; active: boolean; pairing: boolean; relay: string }
export type BluetoothConnectOptions = { pick: boolean; peer?: string; startPairing?: boolean }
export type AuthService = 'navigation' | 'storage'
export type AuthRequest = { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: string; signal?: AbortSignal; storageOrigin?: string }
