import { identifiedCar, savedCar, saveCar, type DeviceCar } from './car-brands.ts'
import { useAppPreferences } from './app-preferences.ts'
import { useDeviceSettings } from './use-device-settings.ts'
import { parseRouteLocation, routePath } from './route-location.ts'
import { clearNavigationPosition } from './navigation-position.ts'
import { App as CapacitorApp } from '@capacitor/app'
import { getFork } from './forks.ts'
import { deviceFeatures } from './device-capabilities.ts'
import { methodUnavailable } from './device-errors.ts'
import { DeviceCapabilities } from './device-methods.ts'
import { Capacitor } from '@capacitor/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { type DeviceTab } from './device-workspace.tsx'
import { AsiusBluetoothTransport } from './bluetooth.ts'
import { type AppClient, type TransportState } from './app-client.ts'
import { bluetoothError } from './bluetooth-errors.ts'
import { IDENTITY_RESET_STORAGE_KEY, resetClientIdentity, saveClientState } from './client-storage.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { type DeviceHomeInfo } from './device-home.tsx'
import { SCREEN_PAIRING_EVENT } from './screen-pairing.ts'
import { isSelectedPeer } from './selected-peer.ts'
import { LAST_DEVICE_STORAGE_KEY, RELAY_WS_URL, RELAY_DEVICE_TIMEOUT_MS, saveClient, LiveState, BlePairingState, deviceCacheKey, loadDeviceCache, saveDeviceCache, loadBleDevices, saveBleDevices, shortKey } from './app-state.ts'
import { applyPageTheme } from './app-preferences.ts'
import { devicePagePath, Mode, modeFromPath } from './app-routing.ts'
export type AppSession = ReturnType<typeof useAppSession>
// Installing software clones a repository and can take minutes.
const LONG_METHODS: Record<string, number> = { factoryReset: 180_000, startStream: 40_000, installSoftware: 900_000, getSoftwareBranches: 70_000, uninstallSoftware: 120_000, checkOsUpdate: 60_000, installOsUpdate: 120_000 }
export function useAppSession({ client, onIdentityReset }: { client: AppClient; onIdentityReset: (client: AppClient) => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [, rerender] = useState(0)
  const [webTransportState, setWebTransportState] = useState<TransportState>({ kind: 'web', connected: false, connecting: true })
  const [relayConnectedPeers, setRelayConnectedPeers] = useState<Record<string, boolean>>({})
  const relayPeerTimers = useRef(new Map<string, number>())
  const [bluetoothStates, setBluetoothStates] = useState<Record<string, TransportState>>({})
  const mode = useMemo(() => modeFromPath(location.pathname, location.search), [location.pathname, location.search])
  const pairPage = mode === 'pair' ? (location.pathname.split('/').filter(Boolean)[1] ?? '') : ''
  const { themePreference, setThemePreference, distanceUnit, setDistanceUnit, resolvedTheme } = useAppPreferences()
  const [to, setTo] = useState(() => {
    const fromUrl = location.pathname.split('/').filter(Boolean)[0]
    const lastDevice = client.selectedPeer ?? localStorage.getItem(LAST_DEVICE_STORAGE_KEY) ?? ''
    return (fromUrl && client.peers[fromUrl] ? fromUrl : client.peers[lastDevice] ? lastDevice : Object.keys(client.peers)[0]) ?? ''
  })
  const initialDeviceCache = useRef(loadDeviceCache(to)).current
  const selectedPeerKey = useRef(to)
  const [bleDevices, setBleDevices] = useState(loadBleDevices)
  const [appActive, setAppActive] = useState(() => !Capacitor.isNativePlatform() && document.visibilityState === 'visible')
  const [blePairing, setBlePairing] = useState<BlePairingState>({ status: 'idle' })
  const pairingMethod = pairPage === 'phone' ? 'phone' : pairPage === 'qr' ? 'qr' : 'bluetooth'
  const [accessVersion, setAccessVersion] = useState(0)
  const [liveState, setLiveState] = useState<LiveState | undefined>(initialDeviceCache?.liveState)
  const [deviceDataFresh, setDeviceDataFresh] = useState(false)
  const [capabilities, setCapabilities] = useState<DeviceCapabilities | undefined>(initialDeviceCache?.capabilities)
  const [capabilitiesError, setCapabilitiesError] = useState('')
  const features = deviceFeatures(capabilities)

  useEffect(() => {
    if (to) localStorage.setItem(LAST_DEVICE_STORAGE_KEY, to)
    else localStorage.removeItem(LAST_DEVICE_STORAGE_KEY)
  }, [to])

  useEffect(() => {
    // The unpaired landing page always uses the dark theme.
    applyPageTheme(location.pathname === '/' && !client.peers[to] ? 'dark' : resolvedTheme)
  }, [client, location.pathname, resolvedTheme, to])
  const [forgetDeviceConfirming, setForgetDeviceConfirming] = useState(false)
  const [forgetDeviceError, setForgetDeviceError] = useState('')
  const [forgetDeviceBusy, setForgetDeviceBusy] = useState(false)
  const [identityResetConfirming, setIdentityResetConfirming] = useState(false)
  const [identityResetBusy, setIdentityResetBusy] = useState(false)
  const [identityResetError, setIdentityResetError] = useState('')

  const append = useCallback((_line: string) => {}, [])
  const updateTransportState = useCallback((state: TransportState) => {
    if (state.kind === 'web') {
      setWebTransportState(state)
      if (!state.connected) setRelayConnectedPeers({})
    } else if (state.peer) {
      setBluetoothStates((states) => ({ ...states, [state.peer!]: state }))
    }
  }, [])
  const selectedBluetoothState = bluetoothStates[to]
  const webConnected = webTransportState.connected
  const relayDeviceConnected = webConnected && !!relayConnectedPeers[to]
  const bluetoothConnected = !!selectedBluetoothState?.connected
  const status =
    relayDeviceConnected || bluetoothConnected ? 'connected' : webTransportState.connecting || selectedBluetoothState?.connecting ? 'connecting' : webTransportState.error || selectedBluetoothState?.error ? 'error' : 'disconnected'
  // Device settings need the write role. A read app (a car screen) sees Live, recordings, and navigation only.
  const deviceControlsDisabled = status !== 'connected' || !to || !features.write

  const callMethod = useCallback(
    async (method: string, params?: unknown) => {
      if (status !== 'connected') throw new Error('not connected')
      if (!to) throw new Error('no paired device selected')
      return client.callMethod(to, method, params, LONG_METHODS[method])
    },
    [client, status, to],
  )

  const settings = useDeviceSettings({ client, to, mode, status, selectedPeerKey, initialDeviceCache, liveState, setLiveState, rerender, callMethod, append, programUpdates: features.updates })
  const { networkState, softwareUpdateState, tailscaleState, softwareUpdate, resetDeviceSettings } = settings
  const selectPeer = useCallback(
    (publicKey: string) => {
      const changed = selectedPeerKey.current !== publicKey
      selectedPeerKey.current = publicKey
      setTo(publicKey)
      setForgetDeviceError('')
      setForgetDeviceConfirming(false)
      if (changed) {
        const cached = loadDeviceCache(publicKey)
        setLiveState(cached?.liveState)
        setDeviceDataFresh(false)
        setCapabilities(cached?.capabilities)
        setCapabilitiesError('')
        resetDeviceSettings(cached)
      }
    },
    [resetDeviceSettings],
  )

  useEffect(() => {
    if (!to || (!liveState && !networkState && !softwareUpdateState && !tailscaleState && !capabilities)) return
    const timer = window.setTimeout(() => saveDeviceCache(to, { liveState, networkState, softwareUpdateState, tailscaleState, capabilities }), 500)
    return () => window.clearTimeout(timer)
  }, [liveState, networkState, softwareUpdateState, tailscaleState, capabilities, to])

  const refreshCapabilities = useCallback(async () => {
    const device = selectedPeerKey.current
    try {
      const result = DeviceCapabilities.parse(await callMethod('getCapabilities'))
      if (!isSelectedPeer(selectedPeerKey.current, device)) return
      setCapabilities(result)
      setCapabilitiesError('')
      return result
    } catch (error) {
      if (!isSelectedPeer(selectedPeerKey.current, device)) return
      setCapabilitiesError(methodUnavailable(error) ? 'This device runs an unsupported system. Update VamOS to use it with this app.' : error instanceof Error ? error.message : String(error))
    }
  }, [callMethod])
  // A changed program or installed software can change the available methods.
  const programKey = deviceDataFresh && liveState ? JSON.stringify([liveState.program?.name, liveState.program?.version, liveState.software?.url, liveState.software?.branch, liveState.software?.installedAt]) : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: programKey is the trigger for a fresh capability list
  useEffect(() => {
    if (status !== 'connected' || !to) return
    void refreshCapabilities()
  }, [refreshCapabilities, status, to, programKey])

  useEffect(() => {
    const routeDevice = location.pathname.split('/').filter(Boolean)[0]
    if (mode === 'pair' || (mode === 'app-settings' && routeDevice === 'settings')) return
    if (routeDevice && client.peers[routeDevice]) {
      if (routeDevice !== selectedPeerKey.current) selectPeer(routeDevice)
    } else if (!routeDevice && selectedPeerKey.current) {
      navigate(`/${selectedPeerKey.current}`, { replace: true })
    } else if (routeDevice) {
      navigate('/', { replace: true })
    }
  }, [client, location.pathname, mode, navigate, selectPeer])

  const setMode = useCallback(
    (nextMode: Mode) => {
      const device = selectedPeerKey.current
      const route = parseRouteLocation(location.pathname)
      if (route && route.owner === device && nextMode !== 'overview' && nextMode !== 'pair' && nextMode !== 'app-settings') {
        navigate(`${routePath(device, route.id, route)}${nextMode === 'routes' ? '' : `?tab=${nextMode}`}`)
      } else navigate(devicePagePath(device, nextMode))
    },
    [navigate, location.pathname],
  )

  useEffect(() => {
    if (mode !== 'pair') return
    if (!pairPage && location.hash.startsWith('#share=')) {
      navigate(`/pair/qr${location.hash}`, { replace: true })
      return
    }
    if (pairPage === 'demo' && client.peers[DEMO_DEVICE_PUBLIC_KEY]) {
      selectPeer(DEMO_DEVICE_PUBLIC_KEY)
      navigate(`/${DEMO_DEVICE_PUBLIC_KEY}`, { replace: true })
    }
  }, [client, location.hash, mode, navigate, pairPage, selectPeer])

  const selectPeerOnCurrentPage = useCallback(
    (publicKey: string) => {
      if (publicKey === selectedPeerKey.current) return
      if (mode === 'pair') {
        selectPeer(publicKey)
        return
      }
      const recording = parseRouteLocation(location.pathname)
      const query = new URLSearchParams(location.search)
      if (recording) query.delete('tab')
      navigate({ pathname: devicePagePath(publicKey, mode), search: query.toString(), hash: recording ? '' : location.hash })
    },
    [location.pathname, location.search, location.hash, mode, navigate, selectPeer],
  )

  useEffect(() => {
    client.onselectionchange = (peer) => {
      if (client.peers[peer] && selectedPeerKey.current !== peer) selectPeerOnCurrentPage(peer)
    }
    return () => {
      client.onselectionchange = undefined
    }
  }, [client, selectPeerOnCurrentPage])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a newly selected device must begin with stale data
  useEffect(() => {
    if (status !== 'connected') setDeviceDataFresh(false)
  }, [status, to])

  const connectBluetooth = useCallback(
    async (options: { pick: boolean; peer?: string; startPairing?: boolean }) => {
      if (options.startPairing) setBlePairing({ status: 'connecting' })
      try {
        const result = await client.connectBluetooth(options)
        setBleDevices((devices) => {
          const next = { ...devices, [result.publicKey]: result.deviceId }
          saveBleDevices(next)
          return next
        })
        if (options.pick) selectPeer(result.publicKey)
        if (options.startPairing) {
          saveClient(client)
          setBlePairing({ status: 'paired', peer: result.publicKey })
        }
        return result.publicKey
      } catch (error) {
        if (options.startPairing) {
          const failure = bluetoothError(error)
          setBlePairing({ status: 'error', error: failure.message, errorDetail: failure.detail, errorStage: failure.stage })
        }
        throw error
      }
    },
    [client, selectPeer],
  )

  const retryBluetooth = useCallback(() => {
    if (!to || bluetoothStates[to]?.connected || bluetoothStates[to]?.connecting) return
    const canReconnect = !!bleDevices[to] && (client.native || AsiusBluetoothTransport.canReconnect(bleDevices[to]))
    void connectBluetooth({ pick: !canReconnect, peer: to }).catch((error) => {
      const failure = bluetoothError(error)
      setBluetoothStates((states) => ({ ...states, [to]: { ...states[to], kind: 'bluetooth', peer: to, connected: false, connecting: false, error: failure.message, errorDetail: failure.detail } }))
    })
  }, [bleDevices, bluetoothStates, connectBluetooth, to, client.native])

  useEffect(() => {
    client.onmessage = (message, from) => append(`${shortKey(from)}: ${message}`)
    client.onevent = (name, event, from) => {
      if (name === SCREEN_PAIRING_EVENT) return
      if (name === 'liveState') {
        const incoming = event as LiveState
        const cp = incoming.services?.carParams
        const car = identifiedCar(incoming.car?.brand, incoming.car?.fingerprint) ?? identifiedCar(cp?.brand ?? cp?.carName, cp?.carFingerprint)
        if (car) saveCar(from, car)
        const reportedName = incoming.deviceName?.trim()
        if (reportedName && client.peers[from] && client.peers[from].label !== reportedName) {
          client.peers[from] = { ...client.peers[from], label: reportedName }
          saveClient(client)
          rerender((version) => version + 1)
        }
        if (isSelectedPeer(selectedPeerKey.current, from)) {
          setDeviceDataFresh(true)
          setLiveState({
            ...incoming,
            receivedAt: !client.native && Number.isFinite(incoming.receivedAt) ? incoming.receivedAt : Date.now(),
          })
        }
        return
      }
      append(`${shortKey(from)} event ${name}: ${JSON.stringify(event)}`)
    }
    client.onpair = (peer) => {
      saveClient(client)
      selectPeer(peer.publicKey)
      setBlePairing((pairing) => (pairing.peer === peer.publicKey && pairing.status !== 'idle' ? { status: 'paired', peer: peer.publicKey } : pairing))
      rerender((version) => version + 1)
      append(`paired by request: ${shortKey(peer.publicKey)}`)
    }
    client.onblepairerror = (error) => {
      const failure = bluetoothError(error.error)
      setBlePairing((pairing) =>
        pairing.peer === error.from && pairing.id === error.id && (pairing.status === 'waiting' || pairing.status === 'connecting')
          ? { status: 'error', peer: error.from, id: error.id, error: failure.message, errorDetail: failure.detail, errorStage: failure.stage ?? 'confirm' }
          : pairing,
      )
    }
    client.ontransportchange = updateTransportState
    client.onpeeractivity = (kind, peer) => {
      if (kind !== 'web') return
      setRelayConnectedPeers((connected) => (connected[peer] ? connected : { ...connected, [peer]: true }))
      const previousTimer = relayPeerTimers.current.get(peer)
      if (previousTimer !== undefined) window.clearTimeout(previousTimer)
      relayPeerTimers.current.set(
        peer,
        window.setTimeout(() => {
          setRelayConnectedPeers((connected) => ({ ...connected, [peer]: false }))
          relayPeerTimers.current.delete(peer)
        }, RELAY_DEVICE_TIMEOUT_MS),
      )
    }
    client.onerror = (error) => {
      append(`error: ${error}`)
    }

    return () => {
      for (const timer of relayPeerTimers.current.values()) window.clearTimeout(timer)
      relayPeerTimers.current.clear()
      client.onpeeractivity = undefined
      client.close()
    }
  }, [append, client, selectPeer, updateTransportState])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      const update = () => setAppActive(document.visibilityState === 'visible')
      update()
      document.addEventListener('visibilitychange', update)
      return () => document.removeEventListener('visibilitychange', update)
    }

    let removeListener: (() => Promise<void>) | undefined
    let disposed = false
    let stateChanged = false
    void CapacitorApp.getState().then(({ isActive }) => {
      if (!disposed && !stateChanged) setAppActive(isActive)
    })
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (disposed) return
      stateChanged = true
      setAppActive(isActive)
    }).then((handle) => {
      if (disposed) void handle.remove()
      else removeListener = () => handle.remove()
    })

    return () => {
      disposed = true
      void removeListener?.()
    }
  }, [])

  useEffect(() => {
    // A storage app reads recordings from the storage server only. The device refuses its sessions.
    const storageOnly = !!to && client.peers[to]?.role === 'storage'
    client.configure({ peer: to, bluetoothDevices: bleDevices, active: appActive && !storageOnly, pairing: mode === 'pair', relay: RELAY_WS_URL })
  }, [client, to, bleDevices, appActive, mode])

  useEffect(() => {
    if (blePairing.status !== 'paired' || !blePairing.peer) return
    if (mode === 'pair') {
      selectPeer(blePairing.peer)
      navigate(`/${blePairing.peer}`, { replace: true })
    }
    setBlePairing({ status: 'idle' })
  }, [blePairing, mode, navigate, selectPeer])

  useEffect(() => {
    if (blePairing.status !== 'waiting' || !blePairing.expiresAt) return
    const timeout = window.setTimeout(
      () => setBlePairing((pairing) => (pairing.status === 'waiting' ? { ...pairing, status: 'error', error: 'The device did not confirm pairing. Keep it nearby, hold its button for 3 seconds, and try again.', errorStage: 'confirm' } : pairing)),
      Math.max(0, blePairing.expiresAt * 1000 - Date.now()),
    )
    return () => clearTimeout(timeout)
  }, [blePairing.expiresAt, blePairing.status])

  const peers = Object.keys(client.peers)
  // Older builds expose the last vehicle through the parameter catalog, even while parked.
  const legacyCarReport = deviceDataFresh && !!liveState && !('car' in liveState)
  const [lastReadCar, setLastReadCar] = useState<{ device: string; car: DeviceCar }>()
  useEffect(() => {
    if (!to || status !== 'connected' || !legacyCarReport) return
    const abort = new AbortController()
    void import('./read-device-car.ts').then(async ({ readDeviceCar }) => {
      const car = await readDeviceCar(client, to, abort.signal)
      if (!abort.signal.aborted && car) {
        saveCar(to, car)
        setLastReadCar({ device: to, car })
      }
    }).catch(() => { /* Keep the last identified vehicle if this device cannot report it. */ })
    return () => abort.abort()
  }, [client, to, status, legacyCarReport])

  const selectedPeer = to ? client.peers[to] : undefined

  const params = settings.shownParams
  const fork = getFork(liveState?.version)
  /** The busy reason the device reports, for example "engaged". The device refuses restricted actions while busy. */
  const deviceBusy = deviceDataFresh && typeof liveState?.busy === 'string' && liveState.busy ? liveState.busy : undefined
  const busyRestricted = deviceControlsDisabled || !!deviceBusy
  const missingDeviceState = !liveState?.services?.deviceState
  const missingPeripheralState = !liveState?.services?.peripheralState
  useEffect(() => {
    if (status !== 'connected' || !to || !features.telemetry || (!missingDeviceState && !missingPeripheralState)) return
    let cancelled = false
    const services = [missingDeviceState ? 'deviceState' : undefined, missingPeripheralState ? 'peripheralState' : undefined].filter(Boolean) as string[]
    void Promise.all(
      services.map(async (service) => {
        const message = (await callMethod('getMessage', { service, timeout: 2000 })) as Record<string, any>
        return [service, message[service] ?? message.data?.[service] ?? message] as const
      }),
    )
      .then((entries) => {
        if (cancelled) return
        setLiveState((state) => ({
          ...(state ?? {}),
          services: { ...(state?.services ?? {}), ...Object.fromEntries(entries) },
        }))
      })
      .catch((error) => append(`device telemetry: ${error instanceof Error ? error.message : String(error)}`))
    return () => {
      cancelled = true
    }
  }, [append, callMethod, features.telemetry, missingDeviceState, missingPeripheralState, status, to])

  const forgetDevice = async (publicKey: string) => {
    const peer = client.peers[publicKey]
    if (!peer) return
    client.removePeer(publicKey)
    try {
      await saveClientState(client)
    } catch (error) {
      client.peers[publicKey] = peer
      throw error
    }

    setBleDevices((devices) => {
      const next = { ...devices }
      delete next[publicKey]
      saveBleDevices(next)
      return next
    })
    setBluetoothStates((states) => {
      const next = { ...states }
      delete next[publicKey]
      return next
    })
    const timer = relayPeerTimers.current.get(publicKey)
    if (timer !== undefined) window.clearTimeout(timer)
    relayPeerTimers.current.delete(publicKey)
    setRelayConnectedPeers((connected) => {
      const next = { ...connected }
      delete next[publicKey]
      return next
    })
    localStorage.removeItem(deviceCacheKey(publicKey))
    clearNavigationPosition(publicKey)
    if (selectedPeerKey.current === publicKey) {
      const nextDevice = Object.keys(client.peers)[0] ?? ''
      selectPeer(nextDevice)
      navigate(nextDevice ? `/${nextDevice}` : '/')
    }
    rerender((version) => version + 1)
  }

  const confirmForgetDevice = async () => {
    setForgetDeviceBusy(true)
    setForgetDeviceError('')
    try {
      await forgetDevice(to)
    } catch (error) {
      setForgetDeviceError(error instanceof Error ? error.message : String(error))
    } finally {
      setForgetDeviceBusy(false)
    }
  }

  const resetAppIdentity = async () => {
    setIdentityResetBusy(true)
    setIdentityResetError('')
    try {
      const next = await resetClientIdentity()
      client.close()
      navigate('/pair', { replace: true })
      onIdentityReset(next)
    } catch (error) {
      setIdentityResetError(error instanceof Error ? error.message : 'Could not reset app identity.')
      setIdentityResetBusy(false)
    }
  }
  useEffect(() => {
    const resetInAnotherTab = (event: StorageEvent) => {
      if (event.key === IDENTITY_RESET_STORAGE_KEY && event.newValue) {
        client.close()
        window.location.replace('/pair')
      }
    }
    window.addEventListener('storage', resetInAnotherTab)
    return () => window.removeEventListener('storage', resetInAnotherTab)
  }, [client])

  const standalonePage = mode === 'pair' || (mode === 'app-settings' && !selectedPeer)

  const deviceHome: DeviceHomeInfo = {
    lastReportAt: liveState?.receivedAt,
    connectionLabel: relayDeviceConnected && bluetoothConnected ? 'Internet + Bluetooth' : relayDeviceConnected ? 'Internet' : bluetoothConnected ? 'Bluetooth' : undefined,
    connected: status === 'connected',
    liveState: deviceDataFresh ? liveState : undefined,
    softwareUpdate,
    software: liveState?.software !== undefined ? liveState.software : capabilities?.software,
    softwareInstall: deviceDataFresh ? liveState?.softwareInstall : undefined,
    program: liveState?.program !== undefined ? liveState.program : capabilities?.program,
    features,
    version: liveState?.version?.version,
    branch: liveState?.version?.branch,
    osVersion: liveState?.os?.version ?? capabilities?.os.version ?? undefined,
    osUpdate: liveState?.osUpdate,
    wifiName: settings.networkStateError ? undefined : settings.connectedWifiName,
    deviceType: selectedPeer?.deviceType ?? liveState?.services?.deviceState?.deviceType,
    car: identifiedCar(liveState?.car?.brand, liveState?.car?.fingerprint) ?? (lastReadCar?.device === to && legacyCarReport ? lastReadCar.car : savedCar(to)),
  }

  const activeTab: DeviceTab =
    mode === 'routes' ? 'routes' : ['device-settings', 'controls', 'network', 'access', 'access-scan', 'access-qr', 'software', 'developer', 'params', 'ssh', 'cabana', 'app-settings'].includes(mode) ? 'settings' : 'home'
  const pageTitle =
    (
      {
        routes: 'Routes',
        'device-settings': 'Settings',
        controls: 'Controls',
        network: 'Network',
        software: 'Software',
        params: 'Parameters',
        developer: 'Developer settings',
        access: 'Access',
        'access-scan': 'Scan QR',
        'access-qr': 'Show QR',
        ssh: 'Terminal',
        cabana: 'Cabana',
        pair: pairPage === 'approve' ? 'Share access' : pairPage === 'qr' || pairPage === 'phone' ? 'With QR code' : '',
        'app-settings': 'App settings',
      } as Partial<Record<Mode, string>>
    )[mode] ?? ''
  const bluetoothAvailable = client.native || AsiusBluetoothTransport.available()

  return {
    settings,
    accessVersion,
    activeTab,
    relayDeviceConnected,
    bleDevices,
    blePairing,
    bluetoothAvailable,
    bluetoothConnected,
    callMethod,
    client,
    confirmForgetDevice,
    connectBluetooth,
    deviceControlsDisabled,
    deviceDataFresh,
    deviceHome,
    distanceUnit,
    forgetDevice,
    forgetDeviceBusy,
    forgetDeviceConfirming,
    forgetDeviceError,
    fork,
    identityResetBusy,
    identityResetConfirming,
    identityResetError,
    busyRestricted,
    capabilities,
    capabilitiesError,
    deviceBusy,
    features,
    refreshCapabilities,
    liveState,
    location,
    mode,
    navigate,
    pageTitle,
    pairPage,
    pairingMethod,
    params,
    peers,
    resetAppIdentity,
    resolvedTheme,
    retryBluetooth,
    selectPeer,
    selectPeerOnCurrentPage,
    selectedBluetoothState,
    selectedPeer,
    setAccessVersion,
    setDistanceUnit,
    setForgetDeviceConfirming,
    setIdentityResetConfirming,
    setIdentityResetError,
    setMode,
    setThemePreference,
    standalonePage,
    status,
    themePreference,
    to,
    webConnected,
  }
}
