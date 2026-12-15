import { type AppClient } from './app-client.ts'
import type { DeviceCapabilities, OnboardingStatus, SoftwareInfo, SoftwareInstall } from './openpilot-methods.ts'
import { saveClientState } from './client-storage.ts'
import { pairingTokenFromUrl } from './screen-pairing.ts'
import { relayUrl, serverUrls } from './server-urls.ts'
import type { PairingStage } from './bluetooth-errors.ts'

export const BLE_DEVICES_STORAGE_KEY = 'asius-bluetooth-devices'

export const LAST_DEVICE_STORAGE_KEY = 'asius-last-device'

export const RELAY_WS_URL = relayUrl(serverUrls.api)

export const ATHENA_DEVICE_TIMEOUT_MS = 12_000

export const saveClient = (client: AppClient) => void saveClientState(client).catch((error) => console.error('Failed to save app identity', error))

export type OsUpdateState = { state?: string; phase?: string; progress?: number; version?: string; error?: string; [key: string]: unknown }

/** Agent keys come from VamOS. The other keys come from the installed program and exist only while it runs. */
export type LiveState = {
  busy?: string | null
  os?: { version?: string | null }
  osUpdate?: OsUpdateState | null
  program?: { name: string; version?: string | null } | null
  software?: SoftwareInfo | null
  softwareInstall?: SoftwareInstall | null
  softwareUpdate?: SoftwareUpdateState
  onboarding?: OnboardingStatus
  gpu?: string
  ts?: number
  receivedAt?: number
  dongleId?: string
  deviceName?: string
  serial?: string
  version?: { fork?: string; version?: string; branch?: string; commit?: string; remote?: string }
  params?: Record<string, unknown>
  services?: Record<string, any>
  savedCalibration?: Record<string, unknown> | null
  car?: { brand?: string; fingerprint?: string } | null
  offroadAlerts?: { key: string; text: string; severity: number }[]
  authorizedPeers?: string[]
}

export type NetworkItem = {
  ssid: string
  strength: number
  securityType: number
  saved?: boolean
  tethering?: boolean
  connected?: boolean
  connecting?: boolean
  passwordRequired?: boolean
}

export type NetworkState = {
  capabilities: { hotspot: boolean; cellular: boolean }
  networkType?: number
  networkMetered?: boolean
  wifi?: { ssid?: string | null; status?: number }
  networks?: NetworkItem[]
  operation?: { action: string; ssid: string; state: string; error: string; updatedAt: number }
  localIp?: string
  localIps?: { interface: string; address: string }[]
  currentNetworkMetered?: number
  tetheringActive?: boolean
  tetheringPassword?: string
  gsmRoaming?: boolean
  gsmMetered?: boolean
  gsmApn?: string
}

export type TailscaleState = {
  running: boolean
  connected: boolean
  user?: string | null
  backendState?: string
  authUrl?: string | null
  ips?: string[]
  hostname?: string | null
  dnsName?: string | null
  online?: boolean
  relay?: string | null
  keyExpiry?: string | null
  error?: string
}

/** Update state of the installed program (openpilot updater params). */
export type SoftwareUpdateState = Record<string, unknown>

export type BlePairingState = {
  status: 'idle' | 'connecting' | 'waiting' | 'paired' | 'error'
  peer?: string
  requestId?: string
  expiresAt?: number
  error?: string
  errorDetail?: string
  /** The pairing step that failed. */
  errorStage?: PairingStage
}

export type CachedDeviceData = {
  liveState?: LiveState
  networkState?: NetworkState
  softwareUpdateState?: SoftwareUpdateState
  tailscaleState?: TailscaleState
  capabilities?: DeviceCapabilities
  cachedAt: number
}

export const deviceCacheKey = (publicKey: string) => `asius-device-cache:${publicKey}`

export const loadDeviceCache = (publicKey: string): CachedDeviceData | undefined => {
  if (!publicKey) return undefined
  try {
    return JSON.parse(localStorage.getItem(deviceCacheKey(publicKey)) ?? '') as CachedDeviceData
  } catch {
    return undefined
  }
}

export const saveDeviceCache = (publicKey: string, data: Omit<CachedDeviceData, 'cachedAt'>) => {
  if (!publicKey) return
  try {
    localStorage.setItem(deviceCacheKey(publicKey), JSON.stringify({ ...data, cachedAt: Date.now() }))
  } catch {
    // A cache failure must never prevent the live device UI from working.
  }
}

export const loadBleDevices = () => {
  try {
    return JSON.parse(localStorage.getItem(BLE_DEVICES_STORAGE_KEY) ?? '{}') as Record<string, string>
  } catch {
    return {}
  }
}

export const saveBleDevices = (devices: Record<string, string>) => localStorage.setItem(BLE_DEVICES_STORAGE_KEY, JSON.stringify(devices))

export const shortKey = (key: string) => `${key.slice(0, 8)}...${key.slice(-6)}`

export const petAdjectives = ['quiet', 'bright', 'steady', 'swift', 'calm', 'brave', 'sharp', 'clear', 'bold', 'silent', 'warm', 'cool']

export const petColors = ['blue', 'green', 'red', 'gold', 'silver', 'black', 'white', 'violet', 'amber', 'cyan', 'orange', 'slate']

export const petNouns = ['comet', 'river', 'signal', 'orbit', 'summit', 'pixel', 'vector', 'beacon', 'rocket', 'harbor', 'forest', 'stone']

export const keyHash = (key: string) => {
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export const keyName = (key: string) => {
  const hash = keyHash(key)
  return `${petAdjectives[hash % petAdjectives.length]} ${petColors[(hash >>> 8) % petColors.length]} ${petNouns[(hash >>> 16) % petNouns.length]}`
}

export const peerDisplayName = (peer?: { publicKey: string; label?: string }) => (peer ? peer.label?.trim() || keyName(peer.publicKey) : '')

export const pairingUrlFromLocation = () => (pairingTokenFromUrl(location.href) ? location.href : '')
