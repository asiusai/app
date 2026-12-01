import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react'
import { type AppClient } from './app-client.ts'
import { describeSoftwareError } from './software-errors.ts'
import { softwareUpdateProgress } from './device-status.ts'
import { isSelectedPeer } from './selected-peer.ts'
import { saveSoundVolume as saveVolume } from './sound-volume-settings.ts'
import { saveClient, LiveState, NetworkItem, NetworkState, TailscaleState, SoftwareState, peerDisplayName } from './app-state.ts'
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

export function useDeviceSettings({ client, to, mode, status, selectedPeerKey, initialDeviceCache, liveState, setLiveState, rerender, callMethod, append }: DeviceSettingsOptions) {
  const selectedPeer = client.peers[to]
  const params = liveState?.params ?? {}
  const homeDeviceState = liveState?.services?.deviceState ?? {}
  const [networksOpen, setNetworksOpen] = useState(false)
  const [networkState, setNetworkState] = useState<NetworkState | undefined>(initialDeviceCache?.networkState)
  const [networkStateError, setNetworkStateError] = useState('')
  const networkRefreshInFlight = useRef(false)

  const [softwareState, setSoftwareState] = useState<SoftwareState | undefined>(initialDeviceCache?.softwareState)
  const [deviceNameInput, setDeviceNameInput] = useState('')
  const [deviceNameEditing, setDeviceNameEditing] = useState(false)
  const [deviceNameBusy, setDeviceNameBusy] = useState(false)
  const [deviceNameError, setDeviceNameError] = useState('')
  const [copiedIp, setCopiedIp] = useState(false)
  const [selectedNetwork, setSelectedNetwork] = useState<NetworkItem>()
  const [networkPassword, setNetworkPassword] = useState('')
  const [networkError, setNetworkError] = useState('')
  const networkOperationSeen = useRef(0)

  const [tetheringPasswordInput, setTetheringPasswordInput] = useState('')
  const [apnInput, setApnInput] = useState('')
  const [branchInput, setBranchInput] = useState('')
  const [networkBusy, setNetworkBusy] = useState('')
  const [tailscaleState, setTailscaleState] = useState<TailscaleState | undefined>(initialDeviceCache?.tailscaleState)
  const [softwareBusy, setSoftwareBusy] = useState('')
  const [softwareActionError, setSoftwareActionError] = useState('')

  useEffect(() => {
    if (!deviceNameEditing) setDeviceNameInput(liveState?.deviceName?.trim() || peerDisplayName(selectedPeer))
  }, [deviceNameEditing, liveState?.deviceName, selectedPeer])

  const saveParams = async (updates: Record<string, unknown>) => {
    try {
      const result = (await callMethod('saveParams', { params_to_update: updates })) as Record<string, string>
      const failed = Object.values(result).find((value) => value.startsWith('error:'))
      if (failed) throw new Error(failed)
      setLiveState((state) => (state ? { ...state, params: { ...(state.params ?? {}), ...updates } } : state))
      append(`saveParams: ${JSON.stringify(result)}`)
      return true
    } catch (error) {
      append(`saveParams: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  const saveDeviceName = async () => {
    const name = deviceNameInput.trim()
    if (!name || !to) return
    setDeviceNameBusy(true)
    setDeviceNameError('')
    try {
      const result = (await callMethod('setDeviceName', { name })) as { name: string }
      client.peers[to] = { ...client.peers[to], publicKey: to, label: result.name }
      saveClient(client)
      setLiveState((state) => (state ? { ...state, deviceName: result.name } : state))
      setDeviceNameInput(result.name)
      setDeviceNameEditing(false)
      rerender((version) => version + 1)
    } catch (error) {
      setDeviceNameError(error instanceof Error ? error.message : String(error))
    } finally {
      setDeviceNameBusy(false)
    }
  }

  const saveSoundVolume = (value: number) => saveVolume(value, {
    callMethod,
    isCurrent: () => isSelectedPeer(selectedPeerKey.current, to),
    preview: liveState?.ignition === false,
    onSaved: (SoundVolume) => setLiveState((state) => state ? { ...state, params: { ...state.params, SoundVolume } } : state),
  })

  const refreshNetworkState = useCallback(async () => {
    if (networkRefreshInFlight.current) return
    networkRefreshInFlight.current = true
    try {
      const state = (await callMethod('getNetworkState')) as NetworkState
      if (!isSelectedPeer(selectedPeerKey.current, to)) return
      setNetworkState(state)
      setNetworkStateError('')
      setTetheringPasswordInput(state.tetheringPassword ?? '')
      setApnInput(state.gsmApn ?? '')
      if (state.operation?.state === 'failed' && state.operation.updatedAt > networkOperationSeen.current) {
        networkOperationSeen.current = state.operation.updatedAt
        setNetworkError(state.operation.error || `Could not ${state.operation.action} ${state.operation.ssid}.`)
        const failedNetwork = state.networks?.find((network) => network.ssid === state.operation?.ssid)
        if (state.operation.action === 'connect' && failedNetwork && failedNetwork.securityType !== 0) {
          setNetworkPassword('')
          setSelectedNetwork(failedNetwork)
        }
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
      setSoftwareState(state)
      setBranchInput(String(state.UpdaterTargetBranch ?? ''))
    } catch (error) {
      append(`getParams software: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [append, callMethod])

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
    if (mode !== 'network' || status !== 'connected' || !to) return
    const timer = window.setInterval(() => void refreshNetworkState(), 1500)
    return () => window.clearInterval(timer)
  }, [mode, refreshNetworkState, status, to])

  const networkAction = async (busy: string, method: string, params?: unknown) => {
    setNetworkBusy(busy)
    setNetworkError('')
    try {
      const result = (await callMethod(method, params)) as { success?: number; error?: string }
      if (result?.success === 0) throw new Error(result.error || `${method} failed`)
      append(`${method}: ${JSON.stringify(result)}`)
      setTimeout(() => void refreshNetworkState(), 300)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setNetworkError(message)
      append(`${method}: ${message}`)
      return false
    } finally {
      setNetworkBusy('')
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
      const result = await callMethod(method, params)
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

  const wifiName = networkState?.wifi?.ssid

  const networkIp = networkState?.localIp || networkState?.localIps?.find((ip) => ip.interface !== 'lo')?.address

  const connectedWifiName = wifiName && wifiName.toLowerCase() !== 'none' ? wifiName : undefined

  const networkIpInterface = networkState?.localIps?.find((ip) => ip.address === networkIp)?.interface

  const wiredNetwork = Number(currentNetworkType) === 6 || ([0, 1].includes(Number(currentNetworkType)) && !connectedWifiName && Boolean(networkIp) && !networkIpInterface?.startsWith('wlan') && networkIpInterface !== 'lo')

  const networkName = connectedWifiName ?? (wiredNetwork ? 'LAN' : Number(currentNetworkType) === 1 ? undefined : networkTypeName(currentNetworkType))
  const resetDeviceSettings = useCallback((cached?: CachedDeviceData) => {
    setNetworksOpen(false)
    setSelectedNetwork(undefined)
    setNetworkState(cached?.networkState)
    setNetworkStateError('')
    setNetworkError('')
    networkOperationSeen.current = 0
    setTailscaleState(cached?.tailscaleState)
    setSoftwareState(cached?.softwareState)
    setSoftwareActionError('')
    setSoftwareBusy('')
    setTetheringPasswordInput('')
    setApnInput('')
    setBranchInput('')
  }, [])
  return {
    networksOpen,
    setNetworksOpen,
    networkState,
    networkStateError,
    setNetworkStateError,
    softwareState,
    deviceNameInput,
    setDeviceNameInput,
    setDeviceNameEditing,
    deviceNameBusy,
    deviceNameError,
    copiedIp,
    selectedNetwork,
    setSelectedNetwork,
    networkPassword,
    setNetworkPassword,
    networkError,
    setNetworkError,
    tetheringPasswordInput,
    setTetheringPasswordInput,
    apnInput,
    setApnInput,
    branchInput,
    setBranchInput,
    networkBusy,
    tailscaleState,
    softwareBusy,
    saveParams,
    saveSoundVolume,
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
    resetDeviceSettings,
  }
}
