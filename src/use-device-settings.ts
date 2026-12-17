import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react'
import { type AppClient } from './app-client.ts'
import { describeSoftwareError } from './software-errors.ts'
import { deviceErrorMessage } from './device-errors.ts'
import { softwareUpdateProgress } from './device-status.ts'
import { isSelectedPeer } from './selected-peer.ts'
import { saveClient, LiveState, NetworkState, TailscaleState, SoftwareUpdateState, peerDisplayName } from './app-state.ts'
import { Mode } from './app-routing.ts'
import { asBool, parseReleaseNotes } from './settings-format.tsx'
import type { CachedDeviceData } from './app-state.ts'

const SOFTWARE_UPDATE_PARAM_NAMES = [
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
  /** The installed program provides software updates (openpilot updater). */
  programUpdates: boolean
}

// Device params arrive as strings; the app saves booleans and numbers.
const paramKey = (value: unknown) => (value === true || value === 1 || value === '1' ? '1' : value === false || value === 0 || value === '0' ? '0' : JSON.stringify(value))
const sameParam = (reported: unknown, requested: unknown) =>
  (typeof requested === 'number' && reported === String(requested)) || paramKey(reported) === paramKey(requested)

type Pending = Record<string, { value: unknown; savedAt: number }>

/**
 * The UI shows a saved value at once. A live snapshot received after the save confirms it.
 * A rejected save restores the old value at once; an unconfirmed one expires after 10 s.
 */
function useOptimisticValues(reported: Record<string, unknown>, receivedAt: number, device: string, write: (updates: Record<string, unknown>) => Promise<unknown>, log: (line: string) => void, isCurrent: () => boolean) {
  const [pending, setPending] = useState<Pending>({})
  // biome-ignore lint/correctness/useExhaustiveDependencies: optimistic values belong to the selected device
  useEffect(() => setPending({}), [device])
  useEffect(() => {
    const entries = Object.entries(pending)
    if (!entries.length) return
    const keep = entries.filter(([key, { value, savedAt }]) => Date.now() - savedAt < 10000 && !(receivedAt > savedAt && sameParam(reported[key], value)))
    if (keep.length !== entries.length) setPending(Object.fromEntries(keep))
    const expiry = Math.min(...keep.map(([, { savedAt }]) => savedAt + 10000)) - Date.now()
    if (!keep.length) return
    const timer = setTimeout(() => setPending((current) => ({ ...current })), Math.max(0, expiry))
    return () => clearTimeout(timer)
  }, [pending, reported, receivedAt])
  const shown = Object.keys(pending).length ? { ...reported, ...Object.fromEntries(Object.entries(pending).map(([key, { value }]) => [key, value])) } : reported
  const save = async (updates: Record<string, unknown>) => {
    const savedAt = Date.now()
    const added: Pending = Object.fromEntries(Object.entries(updates).map(([key, value]) => [key, { value, savedAt }]))
    setPending((current) => ({ ...current, ...added }))
    try {
      // All keys or none: a failure is a JSON-RPC error. Only device telemetry confirms the displayed value.
      await write(updates)
      if (isCurrent()) log(`saved ${Object.keys(updates).join(', ')}`)
      return true
    } catch (error) {
      setPending((current) => Object.fromEntries(Object.entries(current).filter(([key, entry]) => entry !== added[key])))
      log(`save ${Object.keys(updates).join(', ')}: ${deviceErrorMessage(error)}`)
      return false
    }
  }
  return { shown, save }
}

export function useDeviceSettings({ client, to, mode, status, selectedPeerKey, initialDeviceCache, liveState, setLiveState, rerender, callMethod, append, programUpdates }: DeviceSettingsOptions) {
  const selectedPeer = client.peers[to]
  const params = liveState?.params ?? {}
  const deviceSettings = liveState?.settings ?? {}
  const homeDeviceState = liveState?.services?.deviceState ?? {}
  const [networkState, setNetworkState] = useState<NetworkState | undefined>(initialDeviceCache?.networkState)
  const [networkStateError, setNetworkStateError] = useState('')
  const networkRefreshInFlight = useRef(false)

  const [softwareUpdateState, setSoftwareUpdateState] = useState<SoftwareUpdateState | undefined>(initialDeviceCache?.softwareUpdateState)
  const [copiedIp, setCopiedIp] = useState(false)
  const [networkError, setNetworkError] = useState('')
  const networkOperationSeen = useRef(0)

  const [networkBusy, setNetworkBusy] = useState('')
  const [tailscaleState, setTailscaleState] = useState<TailscaleState | undefined>(initialDeviceCache?.tailscaleState)
  const [tailscaleError, setTailscaleError] = useState('')
  const [softwareBusy, setSoftwareBusy] = useState('')
  const [softwareActionError, setSoftwareActionError] = useState('')

  const deviceName = liveState?.deviceName?.trim() || peerDisplayName(selectedPeer)

  const isCurrent = () => isSelectedPeer(selectedPeerKey.current, to)
  const receivedAt = liveState?.receivedAt ?? 0
  // Software params (setParams) and VamOS settings (setSettings) are separate namespaces.
  const programParams = useOptimisticValues(params, receivedAt, to, (updates) => callMethod('setParams', { params: updates }), append, isCurrent)
  const settingValues = useOptimisticValues(deviceSettings, receivedAt, to, (updates) => callMethod('setSettings', { settings: updates }), append, isCurrent)
  const shownParams = programParams.shown
  const shownSettings = settingValues.shown
  const saveParams = programParams.save
  const saveSettings = settingValues.save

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

  const refreshSoftwareUpdateState = useCallback(async () => {
    if (!programUpdates) return
    try {
      const state = (await callMethod('getParams', { names: SOFTWARE_UPDATE_PARAM_NAMES })) as SoftwareUpdateState
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      setSoftwareUpdateState(state)
    } catch (error) {
      append(`getParams softwareUpdate state: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [append, callMethod, programUpdates, selectedPeerKey, to])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Availability changes require fresh release notes even while the updater is idle.
  useEffect(() => {
    if (mode !== 'software' || status !== 'connected' || !to) return
    if (liveState?.softwareUpdate?.UpdaterState === 'idle') void refreshSoftwareUpdateState()
  }, [mode, status, to, liveState?.softwareUpdate?.UpdaterState, liveState?.softwareUpdate?.UpdateAvailable, refreshSoftwareUpdateState])

  useEffect(() => {
    if ((mode === 'overview' || mode === 'network') && status === 'connected' && to) {
      void refreshNetworkState()
      if (mode === 'network') void refreshTailscaleState()
    }
    if (mode === 'software' && status === 'connected' && to) void refreshSoftwareUpdateState()
  }, [mode, refreshNetworkState, refreshSoftwareUpdateState, refreshTailscaleState, status, to])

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
      await callMethod(method, params)
      if (!isSelectedPeer(selectedPeerKey.current, to)) return true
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
    const requestedDevice = selectedPeerKey.current
    setNetworkBusy(disconnect ? 'tailscale-disconnect' : 'tailscale')
    setTailscaleError('')
    try {
      const authUrl = (await callMethod('configureTailscale', { disconnect })) as string | null
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      if (disconnect) setTailscaleState({ running: false, connected: false })
      else setTailscaleState((state) => ({ ...state, running: true, connected: false, authUrl }))
      window.setTimeout(() => void refreshTailscaleState(), 500)
    } catch (error) {
      const message = deviceErrorMessage(error)
      if (selectedPeerKey.current === requestedDevice) setTailscaleError(message)
      append(`configureTailscale: ${message}`)
    } finally {
      if (selectedPeerKey.current === requestedDevice) setNetworkBusy('')
    }
  }

  const softwareAction = async (busy: string, method: string, params?: unknown) => {
    const requestedDevice = selectedPeerKey.current
    setSoftwareBusy(busy)
    setSoftwareActionError('')
    try {
      await callMethod(method, params)
      append(`${method}: accepted`)
      setTimeout(() => void refreshSoftwareUpdateState(), 800)
    } catch (error) {
      if (selectedPeerKey.current === requestedDevice) setSoftwareActionError(deviceErrorMessage(error))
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

  const softwareUpdate: SoftwareUpdateState = { ...(softwareUpdateState ?? {}), ...(liveState?.softwareUpdate ?? {}) }

  const updateProgress = softwareUpdateProgress(softwareUpdate)

  const softwareIssue = describeSoftwareError(softwareActionError || softwareUpdate.LastUpdateException)

  const softwareWaitingForInternet = softwareUpdate.UpdaterState === 'waiting for internet' || softwareIssue?.kind === 'network'

  const softwareFailure = softwareIssue?.kind === 'network' ? undefined : softwareIssue

  const softwareDescription = String(softwareUpdate.UpdaterCurrentDescription ?? '')

  const softwareDescriptionParts = softwareDescription.split(' / ').map((part) => part.trim())

  const hasSoftwareDescription = softwareDescriptionParts.length === 4

  const softwareVersion = hasSoftwareDescription ? `${softwareDescriptionParts[0]} (${softwareDescriptionParts[3]})` : String(liveState?.version?.version ?? (softwareDescription || 'Unknown version'))

  const softwareCurrentBranch = hasSoftwareDescription ? softwareDescriptionParts[1] : String(liveState?.version?.branch ?? 'Unknown branch')

  const softwareCommit = hasSoftwareDescription ? softwareDescriptionParts[2] : liveState?.version?.commit?.slice(0, 7)

  const softwareTargetBranch = String(softwareUpdate.UpdaterTargetBranch ?? softwareCurrentBranch)

  const availableBranches = Array.from(
    new Set(
      [softwareTargetBranch, ...(Array.isArray(softwareUpdate.UpdaterAvailableBranches) ? softwareUpdate.UpdaterAvailableBranches.map(String) : String(softwareUpdate.UpdaterAvailableBranches ?? '').split(','))]
        .map((branch) => branch.trim())
        .filter((branch) => branch && !branch.startsWith('Unknown')),
    ),
  )

  const softwareUpdateAvailable = asBool(softwareUpdate.UpdateAvailable)

  const softwareDownloadAvailable = asBool(softwareUpdate.UpdaterFetchAvailable)

  const softwareReleaseNotes = parseReleaseNotes(softwareUpdate.UpdaterNewReleaseNotes ?? softwareUpdate.UpdaterCurrentReleaseNotes)

  // getNetworkState and the program's deviceState both name the type with a string (wifi, ethernet, none).
  const currentNetworkType = String(networkState?.networkType ?? homeDeviceState.networkType ?? '')

  const activeWifi = networkState?.networks?.find((network) => network.connected)
  const wifiName = networkState?.wifi?.status === 'connected' ? (networkState.wifi.ssid ?? undefined) : undefined

  const isLanInterface = (name?: string) => Boolean(name && /^(eth|en)/.test(name))

  const networkIp = networkState?.localIp || networkState?.localIps?.find((ip) => isLanInterface(ip.interface))?.address

  const connectedWifiName = activeWifi?.ssid || (wifiName && wifiName.toLowerCase() !== 'none' ? wifiName : undefined)

  const networkIpInterface = networkState?.localIps?.find((ip) => ip.address === networkIp)?.interface

  const wiredNetwork =
    currentNetworkType === 'ethernet' || (['none', 'wifi', ''].includes(currentNetworkType) && !connectedWifiName && Boolean(networkIp) && isLanInterface(networkIpInterface))

  const networkName = connectedWifiName ?? (wiredNetwork ? 'LAN' : undefined)
  const resetDeviceSettings = useCallback((cached?: CachedDeviceData) => {
    setNetworkState(cached?.networkState)
    setNetworkStateError('')
    setNetworkError('')
    setNetworkBusy('')
    networkOperationSeen.current = 0
    setTailscaleState(cached?.tailscaleState)
    setTailscaleError('')
    setSoftwareUpdateState(cached?.softwareUpdateState)
    setSoftwareActionError('')
    setSoftwareBusy('')
  }, [])
  return {
    shownParams,
    shownSettings,
    networkState,
    refreshNetworkState,
    networkStateError,
    setNetworkStateError,
    softwareUpdateState,
    copiedIp,
    networkError,
    setNetworkError,
    networkBusy,
    tailscaleState,
    tailscaleError,
    setTailscaleError,
    softwareBusy,
    saveParams,
    saveSettings,
    deviceName,
    saveDeviceName,
    networkAction,
    configureTailscale,
    softwareAction,
    copyNetworkIp,
    softwareUpdate,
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
