import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react'
import { type AppClient } from './app-client.ts'
import { describeSoftwareError } from './software-errors.ts'
import { softwareUpdateProgress } from './device-status.ts'
import { isSelectedPeer } from './selected-peer.ts'
import { saveClient, LiveState, NetworkState, TailscaleState, SoftwareState, peerDisplayName } from './app-state.ts'
import { Mode } from './app-routing.ts'
import { asBool, parseReleaseNotes, networkTypeName } from './settings-format.tsx'
import type { CachedDeviceData } from './app-state.ts'

const SOFTWARE_PARAM_NAMES = [
  'UpdaterCurrentDescription',
  'UpdaterCurrentReleaseNotes',
  'UpdaterNewDescription',
  'UpdaterNewReleaseNotes',
  'UpdaterState',
  'UpdaterProgress',
  'UpdaterTargetBranch',
  'UpdaterAvailableBranches',
  'UpdaterLastFetchTime',
  'LastUpdateTime',
  'LastUpdateException',
  'UpdateAvailable',
  'UpdaterFetchAvailable',
  'UpdateFailedCount',
]

type DeviceSettingsOptions = {
  client: AppClient
  to: string
  mode: Mode
  status: string
  selectedPeerKey: RefObject<string>
  initialDeviceCache?: CachedDeviceData
  liveState?: LiveState
  setLiveState: Dispatch<SetStateAction<LiveState | undefined>>
  rerender: Dispatch<SetStateAction<number>>
  callMethod: (method: string, params?: unknown) => Promise<unknown>
  append: (line: string) => void
}

// Device params arrive as strings; the app saves booleans and numbers.
const paramKey = (value: unknown) => (value === true || value === 1 || value === '1' ? '1' : value === false || value === 0 || value === '0' ? '0' : JSON.stringify(value))
const sameParam = (reported: unknown, requested: unknown) =>
  (typeof requested === 'number' && reported === String(requested)) || paramKey(reported) === paramKey(requested)

export function useDeviceSettings({ client, to, mode, status, selectedPeerKey, initialDeviceCache, liveState, setLiveState, rerender, callMethod, append }: DeviceSettingsOptions) {
  const selectedPeer = client.peers[to]
  const params = liveState?.params ?? {}
  const homeDeviceState = liveState?.services?.deviceState ?? {}
  const [networkState, setNetworkState] = useState<NetworkState | undefined>(initialDeviceCache?.networkState)
  const [networkStateError, setNetworkStateError] = useState('')
  const networkRefreshInFlight = useRef(false)

  const [softwareState, setSoftwareState] = useState<SoftwareState | undefined>(initialDeviceCache?.softwareState)
  const [copiedIp, setCopiedIp] = useState(false)
  const [networkError, setNetworkError] = useState('')
  const networkOperationSeen = useRef(0)

  const [networkBusy, setNetworkBusy] = useState('')
  const [tailscaleState, setTailscaleState] = useState<TailscaleState | undefined>(initialDeviceCache?.tailscaleState)
  const [softwareBusy, setSoftwareBusy] = useState('')
  const [softwareActionError, setSoftwareActionError] = useState('')

  const deviceName = liveState?.deviceName?.trim() || peerDisplayName(selectedPeer)

  // The UI shows a saved value at once. A live snapshot received after the save confirms it.
  // A rejected save restores the old value at once; an unconfirmed one expires after 10 s.
  const [pendingParams, setPendingParams] = useState<Record<string, { value: unknown; savedAt: number }>>({})
  // biome-ignore lint/correctness/useExhaustiveDependencies: optimistic values belong to the selected device
  useEffect(() => setPendingParams({}), [to])
  useEffect(() => {
    const pending = Object.entries(pendingParams)
    if (!pending.length) return
    const receivedAt = liveState?.receivedAt ?? 0
    const keep = pending.filter(([key, { value, savedAt }]) => Date.now() - savedAt < 10000 && !(receivedAt > savedAt && sameParam(liveState?.params?.[key], value)))
    if (keep.length !== pending.length) setPendingParams(Object.fromEntries(keep))
    const expiry = Math.min(...keep.map(([, { savedAt }]) => savedAt + 10000)) - Date.now()
    if (!keep.length) return
    const timer = setTimeout(() => setPendingParams((current) => ({ ...current })), Math.max(0, expiry))
    return () => clearTimeout(timer)
  }, [pendingParams, liveState])
  const shownParams = Object.keys(pendingParams).length ? { ...params, ...Object.fromEntries(Object.entries(pendingParams).map(([key, { value }]) => [key, value])) } : params

  const saveParams = async (updates: Record<string, unknown>) => {
    const savedAt = Date.now()
    const pending = Object.fromEntries(Object.entries(updates).map(([key, value]) => [key, { value, savedAt }]))
    setPendingParams((current) => ({ ...current, ...pending }))
    try {
      const result = (await callMethod('saveParams', { params_to_update: updates })) as Record<string, string>
      const failed = Object.values(result).find((value) => value.startsWith('error:'))
      if (failed) throw new Error(failed)
      if (!isSelectedPeer(selectedPeerKey.current, to)) return true
      // A successful RPC acknowledges the write. Only device telemetry confirms the displayed value.
      append(`saveParams: ${JSON.stringify(result)}`)
      return true
    } catch (error) {
      setPendingParams((current) => Object.fromEntries(Object.entries(current).filter(([key, entry]) => entry !== pending[key])))
      append(`saveParams: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  const saveDeviceName = async (value: string) => {
    const name = value.trim()
    if (!name) throw new Error('Enter a device name.')
    if (name === deviceName) return
    const result = (await callMethod('setDeviceName', { name })) as { name: string }
    if (client.peers[to]) {
      client.peers[to] = { ...client.peers[to], label: result.name }
      saveClient(client)
    }
    if (!isSelectedPeer(selectedPeerKey.current, to)) return
    setLiveState((state) => (state ? { ...state, deviceName: result.name } : state))
    rerender((version) => version + 1)
  }

  const refreshNetworkState = useCallback(async () => {
    if (networkRefreshInFlight.current) return
    networkRefreshInFlight.current = true
    try {
      const state = (await callMethod('getNetworkState')) as NetworkState
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      setNetworkState(state)
      setNetworkStateError('')
      if (state.operation?.state === 'failed' && state.operation.updatedAt > networkOperationSeen.current) {
        networkOperationSeen.current = state.operation.updatedAt
        setNetworkError(state.operation.error || `Could not ${state.operation.action} ${state.operation.ssid}.`)
      } else if (state.operation && state.operation.updatedAt > networkOperationSeen.current) {
        networkOperationSeen.current = state.operation.updatedAt
      }
    } catch (error) {
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      setNetworkStateError('Could not refresh Wi-Fi status. Retrying when the device is reachable.')
      append(`getNetworkState: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      networkRefreshInFlight.current = false
    }
  }, [append, callMethod, to, selectedPeerKey.current])

  const refreshTailscaleState = useCallback(async () => {
    try {
      setTailscaleState((await callMethod('getTailscaleState')) as TailscaleState)
    } catch (error) {
      append(`getTailscaleState: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [append, callMethod])

  const refreshSoftwareState = useCallback(async () => {
    try {
      const state = (await callMethod('getParams', { names: SOFTWARE_PARAM_NAMES })) as SoftwareState
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      setSoftwareState(state)
    } catch (error) {
      append(`getParams software: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [append, callMethod, selectedPeerKey, to])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Availability changes require fresh release notes even while the updater is idle.
  useEffect(() => {
    if (mode !== 'software' || status !== 'connected' || !to) return
    if (liveState?.software?.UpdaterState === 'idle') void refreshSoftwareState()
  }, [mode, status, to, liveState?.software?.UpdaterState, liveState?.software?.UpdateAvailable, refreshSoftwareState])

  useEffect(() => {
    if ((mode === 'overview' || mode === 'network') && status === 'connected' && to) {
      void refreshNetworkState()
      if (mode === 'network') void refreshTailscaleState()
    }
    if (mode === 'software' && status === 'connected' && to) void refreshSoftwareState()
  }, [mode, refreshNetworkState, refreshSoftwareState, refreshTailscaleState, status, to])

  useEffect(() => {
    if (!tailscaleState?.authUrl || tailscaleState.connected || mode !== 'network') return
    const timer = window.setInterval(() => void refreshTailscaleState(), 2000)
    return () => window.clearInterval(timer)
  }, [mode, refreshTailscaleState, tailscaleState?.authUrl, tailscaleState?.connected])

  useEffect(() => {
    if ((mode !== 'network' && mode !== 'overview') || status !== 'connected' || !to) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshNetworkState()
    }, mode === 'network' ? 1500 : 30_000)
    return () => window.clearInterval(timer)
  }, [mode, refreshNetworkState, status, to])

  const networkAction = async (busy: string, method: string, params?: Record<string, unknown>) => {
    setNetworkBusy(busy)
    setNetworkError('')
    try {
      const result = (await callMethod(method, params)) as { success?: number; error?: string }
      if (result?.success === 0) throw new Error(result.error || `${method} failed`)
      if (!isSelectedPeer(selectedPeerKey.current, to)) return true
      if (method === 'setTetheringPassword' && typeof params?.password === 'string') {
        const password = params.password
        setNetworkState((state) => state && { ...state, tetheringPassword: password })
      }
      append(`${method}: accepted`)
      await refreshNetworkState()
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (isSelectedPeer(selectedPeerKey.current, to)) setNetworkError(message)
      append(`${method}: ${message}`)
      return false
    } finally {
      if (isSelectedPeer(selectedPeerKey.current, to)) setNetworkBusy('')
    }
  }

  const configureTailscale = async (disconnect = false) => {
    setNetworkBusy('tailscale')
    try {
      const authUrl = (await callMethod('configureTailscale', { disconnect })) as string | null
      if (disconnect) setTailscaleState({ running: false, connected: false })
      else setTailscaleState((state) => ({ ...state, running: true, connected: false, authUrl }))
      window.setTimeout(() => void refreshTailscaleState(), 500)
    } catch (error) {
      append(`configureTailscale: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setNetworkBusy('')
    }
  }

  const softwareAction = async (busy: string, method: string, params?: unknown) => {
    const requestedDevice = selectedPeerKey.current
    setSoftwareBusy(busy)
    setSoftwareActionError('')
    try {
      const result = (await callMethod(method, params)) as { success?: number; error?: string } | null
      if (result?.success === 0) throw new Error(result.error || `${method} failed`)
      append(`${method}: ${JSON.stringify(result)}`)
      setTimeout(() => void refreshSoftwareState(), 800)
    } catch (error) {
      if (selectedPeerKey.current === requestedDevice) setSoftwareActionError(error instanceof Error ? error.message : String(error))
      append(`${method}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (selectedPeerKey.current === requestedDevice) setSoftwareBusy('')
    }
  }

  const copyNetworkIp = async () => {
    if (!networkIp) return
    await navigator.clipboard.writeText(networkIp)
    setCopiedIp(true)
    window.setTimeout(() => setCopiedIp(false), 1500)
  }

  const software = { ...params, ...(softwareState ?? {}), ...(liveState?.software ?? {}) }

  const updateProgress = softwareUpdateProgress(software)

  const softwareIssue = describeSoftwareError(softwareActionError || software.LastUpdateException)

  const softwareWaitingForInternet = software.UpdaterState === 'waiting for internet' || softwareIssue?.kind === 'network'

  const softwareFailure = softwareIssue?.kind === 'network' ? undefined : softwareIssue

  const softwareDescription = String(software.UpdaterCurrentDescription ?? '')

  const softwareDescriptionParts = softwareDescription.split(' / ').map((part) => part.trim())

  const hasSoftwareDescription = softwareDescriptionParts.length === 4

  const softwareVersion = hasSoftwareDescription ? `${softwareDescriptionParts[0]} (${softwareDescriptionParts[3]})` : String(liveState?.version?.version ?? (softwareDescription || 'Unknown version'))

  const softwareCurrentBranch = hasSoftwareDescription ? softwareDescriptionParts[1] : String(liveState?.version?.branch ?? 'Unknown branch')

  const softwareCommit = hasSoftwareDescription ? softwareDescriptionParts[2] : liveState?.version?.commit?.slice(0, 7)

  const softwareTargetBranch = String(software.UpdaterTargetBranch ?? softwareCurrentBranch)

  const availableBranches = Array.from(
    new Set(
      [softwareTargetBranch, ...(Array.isArray(software.UpdaterAvailableBranches) ? software.UpdaterAvailableBranches.map(String) : String(software.UpdaterAvailableBranches ?? '').split(','))]
        .map((branch) => branch.trim())
        .filter((branch) => branch && !branch.startsWith('Unknown')),
    ),
  )

  const softwareUpdateAvailable = asBool(software.UpdateAvailable)

  const softwareDownloadAvailable = asBool(software.UpdaterFetchAvailable)

  const softwareReleaseNotes = parseReleaseNotes(software.UpdaterNewReleaseNotes ?? software.UpdaterCurrentReleaseNotes)

  const currentNetworkType = networkState?.networkType ?? homeDeviceState.networkType

  const activeWifi = networkState?.networks?.find((network) => network.connected && !network.tethering)
  const wifiName = networkState?.wifi?.status === 2 && !networkState.tetheringActive ? networkState.wifi.ssid : undefined

  const networkIp = networkState?.localIp || networkState?.localIps?.find((ip) => ip.interface !== 'lo')?.address

  const connectedWifiName = activeWifi?.ssid || (wifiName && wifiName.toLowerCase() !== 'none' ? wifiName : undefined)

  const networkIpInterface = networkState?.localIps?.find((ip) => ip.address === networkIp)?.interface

  const wiredNetwork = Number(currentNetworkType) === 6 || ([0, 1].includes(Number(currentNetworkType)) && !connectedWifiName && Boolean(networkIp) && !networkIpInterface?.startsWith('wlan') && networkIpInterface !== 'lo')

  const networkName = connectedWifiName ?? (wiredNetwork ? 'LAN' : Number(currentNetworkType) === 1 ? undefined : networkTypeName(currentNetworkType))
  const resetDeviceSettings = useCallback((cached?: CachedDeviceData) => {
    setNetworkState(cached?.networkState)
    setNetworkStateError('')
    setNetworkError('')
    setNetworkBusy('')
    networkOperationSeen.current = 0
    setTailscaleState(cached?.tailscaleState)
    setSoftwareState(cached?.softwareState)
    setSoftwareActionError('')
    setSoftwareBusy('')
  }, [])
  return {
    shownParams,
    networkState,
    networkStateError,
    setNetworkStateError,
    softwareState,
    copiedIp,
    networkError,
    setNetworkError,
    networkBusy,
    tailscaleState,
    softwareBusy,
    saveParams,
    deviceName,
    saveDeviceName,
    networkAction,
    configureTailscale,
    softwareAction,
    copyNetworkIp,
    software,
    updateProgress,
    softwareWaitingForInternet,
    softwareFailure,
    softwareVersion,
    softwareCurrentBranch,
    softwareCommit,
    softwareTargetBranch,
    availableBranches,
    softwareUpdateAvailable,
    softwareDownloadAvailable,
    softwareReleaseNotes,
    networkIp,
    wiredNetwork,
    networkName,
    connectedWifiName,
    resetDeviceSettings,
  }
}
