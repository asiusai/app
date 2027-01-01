import { BackButton } from './page-back.tsx'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { routePath } from './route-location.ts'
import { Bluetooth, BluetoothOff, ChevronDown, LoaderCircle } from 'lucide-react'
import { DeviceWorkspace } from './device-workspace.tsx'
import { type AppClient, deviceModelName } from './app-client.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo/identity.ts'
import { CarLogo, DeviceIndicators, DeviceLinkSummary, IssueBadge, lastConnected } from './device-home.tsx'
import type { RouteWorkspace } from './hosted-routes.tsx'
import { Landing } from './landing.tsx'
import { Button, Popover } from './ui.tsx'
import { peerDisplayName } from './app-state.ts'
import { BluetoothErrorMessage, AppHeader, DevicePickerMenu } from './app-layout.tsx'
import { asBool } from './settings-format.tsx'
import { useAppSession } from './use-app-session.ts'
import { useDeviceRegistration } from './use-device-registration.ts'
import { InternetConnection } from './internet-connection.tsx'

// Memoized pages skip the live state heartbeats that re-render the shell.
const ParameterEditor = lazy(() => import('./parameter-editor.tsx').then((module) => ({ default: memo(module.ParameterEditor) })))
const BrowserSsh = lazy(() => import('./browser-ssh.tsx').then((module) => ({ default: memo(module.BrowserSsh) })))
const DeveloperSettings = lazy(() => import('./developer-page.tsx').then((module) => ({ default: module.DeveloperSettings })))
const AccessSettings = lazy(() => import('./access-page.tsx').then((module) => ({ default: module.AccessSettings })))
const AccessSharingPage = lazy(() => import('./access-page.tsx').then((module) => ({ default: module.AccessSharingPage })))
const SoftwareSettings = lazy(() => import('./software-page.tsx').then((module) => ({ default: module.SoftwareSettings })))
const ControlsSettings = lazy(() => import('./controls-page.tsx').then((module) => ({ default: module.ControlsSettings })))
const NetworkSettings = lazy(() => import('./network-page.tsx').then((module) => ({ default: module.NetworkSettings })))
const SetupWifi = lazy(() => import('./setup-wifi.tsx').then((module) => ({ default: module.SetupWifi })))
const SettingsMenu = lazy(() => import('./device-settings-page.tsx').then((module) => ({ default: module.SettingsMenu })))
const AppSettingsPage = lazy(() => import('./app-settings-page.tsx').then((module) => ({ default: module.AppSettingsPage })))
const PairingPage = lazy(() => import('./pairing-page.tsx').then((module) => ({ default: module.PairingPage })))
const AuthorizePage = lazy(() => import('./authorize-page.tsx').then((module) => ({ default: module.AuthorizePage })))
const LiveCabana = lazy(() => import('./live-cabana.tsx').then((module) => ({ default: memo(module.default) })))
// Routes load only on the Routes page. Its list and viewer render into the workspace through portals.
const RecordedRoutes = lazy(() => import('./hosted-routes.tsx').then((module) => ({ default: memo(module.Routes) })))
function RouteSlots({ workspace, selectorElement, previewElement, onSelection }: { workspace: RouteWorkspace; selectorElement: HTMLElement | null; previewElement: HTMLElement | null; onSelection: (selection: string) => void }) {
  // The workspace shows the preview area only while a route is selected.
  useLayoutEffect(() => onSelection(workspace.selection), [workspace.selection, onSelection])
  useLayoutEffect(() => () => onSelection(''), [onSelection])
  return (
    <>
      {selectorElement ? createPortal(workspace.selector, selectorElement) : null}
      {previewElement && workspace.preview ? createPortal(workspace.preview, previewElement) : null}
    </>
  )
}
function UnavailableFeature() {
  return <p className="app-notice">The installed software does not provide this page.</p>
}

/** Pages that need the write role. The device refuses their methods for a read app. */
const WRITE_MODES = new Set(['controls', 'network', 'software', 'access', 'access-share', 'developer', 'params', 'ssh'])

function NeedsFullAccess() {
  return <p className="app-notice">This app can view this device and set the navigation. Ask the owner for full access to open this page.</p>
}

export function AppShell(props: { client: AppClient; onIdentityReset: (client: AppClient) => void; onDemo: () => void }) {
  const session = useAppSession(props)
  const {
    activeTab,
    relayDeviceConnected,
    bleDevices,
    bluetoothAvailable,
    bluetoothConnected,
    client,
    deviceControlsDisabled,
    deviceDataFresh,
    deviceHome,
    deviceBusy,
    features,
    location,
    mode,
    navigate,
    pageTitle,
    pairPage,
    params,
    peers,
    resolvedTheme,
    retryBluetooth,
    selectPeerOnCurrentPage,
    selectedBluetoothState,
    selectedPeer,
    setMode,
    standalonePage,
    to,
  } = session
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false)
  // Without a program, openpilot-only screens (Drives, Parameters, Cabana) return to Home, while VamOS settings stay reachable.
  const softwareMissing = !!selectedPeer && deviceHome.stack === null
  useEffect(() => {
    if (softwareMissing && ['routes', 'params', 'cabana'].includes(mode)) setMode('overview')
  }, [softwareMissing, mode, setMode])
  const toggleDeviceMenu = () => setDeviceMenuOpen((open) => !open)
  const reportedPersonality = params.LongitudinalPersonality
  const personalityValue = (typeof reportedPersonality === 'number' || typeof reportedPersonality === 'string') && /^[012]$/.test(String(reportedPersonality)) ? Number(reportedPersonality) : undefined
  const [bluetoothMenuOpen, setBluetoothMenuOpen] = useState(false)
  const registration = useDeviceRegistration(to, !standalonePage && !!selectedPeer)
  const contentRef = useRef<HTMLElement>(null)
  const [routeSelection, setRouteSelection] = useState('')
  const [routeSelectorElement, setRouteSelectorElement] = useState<HTMLDivElement | null>(null)
  const [routePreviewElement, setRoutePreviewElement] = useState<HTMLDivElement | null>(null)
  const routesOpen = mode === 'routes' && !standalonePage && !!selectedPeer
  const closeRoutes = useCallback(() => setMode('overview'), [setMode])
  const renderRoutes = useCallback(
    (workspace: RouteWorkspace) => <RouteSlots workspace={workspace} selectorElement={routeSelectorElement} previewElement={routePreviewElement} onSelection={setRouteSelection} />,
    [routeSelectorElement, routePreviewElement],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the scroll position when either route context changes
  useEffect(() => {
    const content = contentRef.current
    content?.scrollTo({ top: 0 })
  }, [mode, to, location.hash, location.key])

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the connection details when navigating
  useEffect(() => setBluetoothMenuOpen(false), [location.pathname])

  // Walk up the logical app hierarchy on Android Back so users never jump sideways into stale sub-pages.
  useEffect(() => {
    const onBack = (event: Event) => {
      if (event.defaultPrevented) return
      if (deviceMenuOpen) {
        event.preventDefault()
        setDeviceMenuOpen(false)
        return
      }
      if (bluetoothMenuOpen) {
        event.preventDefault()
        setBluetoothMenuOpen(false)
        return
      }
      if (mode === 'access-share') {
        event.preventDefault()
        setMode('access')
        return
      }
      if (mode === 'pair' && pairPage) {
        event.preventDefault()
        navigate(pairPage === 'approve' ? (to ? `/${to}` : '/') : '/pair', { replace: pairPage === 'approve' })
        return
      }
      if (mode === 'routes') {
        event.preventDefault()
        const segments = location.pathname.split('/').filter(Boolean)
        if (to && segments.length > 2) navigate(`/${to}/routes`)
        else setMode('overview')
        return
      }
      if (mode === 'device-settings' || mode === 'app-settings' || (mode === 'pair' && selectedPeer)) {
        event.preventDefault()
        setMode('overview')
        return
      }
      if (activeTab === 'settings') {
        event.preventDefault()
        setMode('device-settings')
      }
    }
    window.addEventListener('asius:back', onBack)
    return () => window.removeEventListener('asius:back', onBack)
  }, [activeTab, bluetoothMenuOpen, deviceMenuOpen, location.pathname, mode, navigate, pairPage, selectedPeer, setMode, to])

  const connectionStatus = (
    <div className="device-connection-icons relative flex shrink-0 items-center">
      {bluetoothAvailable ? (
        <>
          <Button
            aria-label="Bluetooth connection"
            aria-expanded={bluetoothMenuOpen}
            title={bluetoothConnected ? 'Bluetooth connected' : selectedBluetoothState?.connecting ? 'Connecting Bluetooth' : 'Bluetooth disconnected'}
            className={`home-link-button ${bluetoothConnected ? 'is-connected' : selectedBluetoothState?.connecting ? 'is-connecting' : ''}`}
            onClick={() => setBluetoothMenuOpen((open) => !open)}
          >
            {selectedBluetoothState?.connecting && !bluetoothConnected ? <LoaderCircle size={15} className="animate-spin [animation-duration:700ms]" /> : bluetoothConnected ? <Bluetooth size={15} /> : <BluetoothOff size={15} />}
          </Button>
          <Popover ariaLabel="Bluetooth details" open={bluetoothMenuOpen} onClose={() => setBluetoothMenuOpen(false)} className="absolute left-0 top-[calc(100%+0.5rem)] z-30 w-64">
            <div role="status" className="text-sm font-semibold">
              {bluetoothConnected ? 'Bluetooth connected' : selectedBluetoothState?.connecting ? 'Connecting Bluetooth…' : 'Bluetooth disconnected'}
            </div>
            {selectedBluetoothState?.error ? <BluetoothErrorMessage message={selectedBluetoothState.error} detail={selectedBluetoothState.errorDetail} /> : null}
            {!bluetoothConnected && !selectedBluetoothState?.connecting ? (
              <>
                {!bleDevices[to] && <p className="mt-2 text-xs text-[var(--sheet-muted)]">Select your device to reconnect Bluetooth.</p>}
                <Button variant="primary" className="mt-3 w-full" onClick={retryBluetooth} disabled={!to}>
                  Connect Bluetooth
                </Button>
              </>
            ) : null}
          </Popover>
        </>
      ) : null}
      <InternetConnection
        key={`${to}:${location.pathname}`}
        connected={relayDeviceConnected}
        bluetoothConnected={bluetoothConnected}
        cellular={/^(cell|[2-5]$)/.test(String(deviceHome.liveState?.services?.deviceState?.networkType ?? ''))}
        registration={registration}
        onSetup={() => {
          setBluetoothMenuOpen(false)
          setDeviceMenuOpen(false)
          setMode('overview')
        }}
      />
    </div>
  )

  if ((location.pathname === '/' && !selectedPeer) || (mode === 'pair' && !pairPage && !location.hash)) {
    const returnPeer = selectedPeer || peers[0]
    return (
      <Landing
        onBack={mode === 'pair' && returnPeer ? () => navigate(`/${returnPeer}`) : undefined}
        onBluetooth={client.native ? () => navigate('/pair/bluetooth') : undefined}
        onQR={() => navigate('/pair/phone')}
        pairing={mode === 'pair' || peers.some((peer) => peer !== DEMO_DEVICE_PUBLIC_KEY)}
        onDemo={props.onDemo}
      />
    )
  }

  return (
    <main className={`device-app theme-${resolvedTheme} h-[var(--app-height,100dvh)] overflow-hidden bg-[var(--sheet-bg)] font-sans text-[var(--sheet-text)]`}>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#09090b]">
        {standalonePage ? (
          <header className="standalone-page-header">
            <div className="device-panel-header">
              <BackButton
                label={mode === 'pair' && pairPage !== 'approve' ? 'Back to pairing options' : 'Back to Home'}
                onClick={() => navigate(mode === 'pair' && pairPage !== 'approve' ? '/pair' : to ? `/${to}` : '/', { replace: pairPage === 'approve' })}
              />
              <h1>{pageTitle}</h1>
            </div>
          </header>
        ) : null}

        <DeviceWorkspace
              routePreviewRef={setRoutePreviewElement}
              routeSelection={routesOpen ? routeSelection : ''}
              key={to}
              enabled={!standalonePage && !!selectedPeer}
              client={client}
              device={to}
              registration={registration}
              networkConnected={relayDeviceConnected}
              home={deviceHome}
              busy={deviceBusy}
              onSoftwareChange={() => void session.refreshCapabilities()}
              capabilitiesError={session.capabilitiesError}
              onSettings={(section) => setMode(section === 'software' ? 'software' : section === 'network' ? 'network' : 'device-settings')}
              onRoute={(route) => navigate(route ? routePath(to!, route) : `/${to}/routes`)}
              activeTab={activeTab}
              onTab={(tab) => setMode(tab === 'home' ? 'overview' : tab === 'settings' ? 'device-settings' : tab)}
              onShare={features.write ? () => setMode('access') : undefined}
              wifiSetup={(onContinue) => (
                <Suspense fallback={null}>
                  <SetupWifi session={session} onContinue={onContinue} />
                </Suspense>
              )}
              personality={{
                value: personalityValue,
                disabled: deviceControlsDisabled,
                onChange: (value) => void session.settings.saveParams({ LongitudinalPersonality: value }),
              }}
              header={(homeView) => (
                <div className="relative">
                  <AppHeader
                    stats={deviceDataFresh}
                    title={
                      <Button aria-haspopup="dialog" aria-expanded={deviceMenuOpen} title="Switch device" className="mb-0.5 flex max-w-full items-center gap-1 py-0.5 text-left outline-none" onClick={toggleDeviceMenu}>
                        <span className="truncate">{selectedPeer ? peerDisplayName(selectedPeer) : 'Select device'}</span>
                        <ChevronDown size={16} className={`home-device-chevron shrink-0 transition ${deviceMenuOpen ? 'rotate-180' : ''}`} />
                      </Button>
                    }
                    subtitle={
                      <div className="home-status-line">
                        {connectionStatus}
                        {deviceHome.connected ? (
                          <>
                            <DeviceIndicators info={deviceHome} />
                            <IssueBadge
                              info={deviceHome}
                              onClick={() => {
                                setDeviceMenuOpen(false)
                                setMode('overview')
                                requestAnimationFrame(() => document.getElementById('home-issues')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
                              }}
                            />
                          </>
                        ) : (
                          <span className="home-last-connected">{lastConnected(deviceHome)}</span>
                        )}
                      </div>
                    }
                    icon={
                      <Button aria-label="Choose device" aria-haspopup="dialog" aria-expanded={deviceMenuOpen} className="grid size-full place-items-center" onClick={toggleDeviceMenu}>
                        {to ? <CarLogo device={to} info={deviceHome} /> : <img src="/asius-logo.svg" alt="Asius" className="size-8 brightness-0 invert" />}
                      </Button>
                    }
                    rightSide={homeView}
                  />

                  {deviceMenuOpen ? (
                    <DevicePickerMenu
                      peers={peers}
                      selected={to}
                      nameFor={(peer) => peerDisplayName(client.peers[peer])}
                      logoFor={(peer) => <CarLogo device={peer} info={peer === to ? deviceHome : undefined} />}
                      detailFor={(peer) => (peer === to ? <DeviceLinkSummary info={deviceHome} bluetooth={bluetoothConnected} bluetoothAvailable={bluetoothAvailable} /> : (deviceModelName(client.peers[peer].deviceType) ?? ''))}
                      onClose={() => setDeviceMenuOpen(false)}
                      onSelect={(peer) => {
                        selectPeerOnCurrentPage(peer)
                        setDeviceMenuOpen(false)
                      }}
                      onPair={() => {
                        setDeviceMenuOpen(false)
                        setMode('pair')
                      }}
                    />
                  ) : null}
                </div>
              )}
            >
              {({ onboardingReset }) => (
                <section ref={contentRef} className="app-content flex min-h-0 w-full flex-1 flex-col overflow-y-auto">
                  {!standalonePage && mode !== 'routes' ? (
                    <div className="device-panel-header">
                      {activeTab === 'settings' ? (
                        <BackButton
                          label={mode === 'access-share' ? 'Back to Access' : mode === 'device-settings' ? 'Back to Home' : 'Back to settings'}
                          onClick={() => setMode(mode === 'access-share' ? 'access' : mode === 'device-settings' ? 'overview' : 'device-settings')}
                        />
                      ) : null}
                      <h1>{pageTitle}</h1>
                    </div>
                  ) : null}
                  <Suspense fallback={<LoaderCircle size={20} className="animate-spin" aria-label="Loading page" />}>
                    {mode === 'pair' ? (
                      <PairingPage session={session} />
                    ) : mode === 'authorize' ? (
                      <AuthorizePage session={session} devices={Object.values(client.peers).filter((peer) => peer.publicKey !== DEMO_DEVICE_PUBLIC_KEY)} />
                    ) : mode === 'app-settings' ? (
                      <AppSettingsPage session={session} />
                    ) : !selectedPeer || mode === 'overview' ? null : !features.write && WRITE_MODES.has(mode) ? (
                      <NeedsFullAccess />
                    ) : mode === 'routes' ? (
                      <div ref={setRouteSelectorElement} />
                    ) : mode === 'device-settings' ? (
                      <SettingsMenu session={session} />
                    ) : mode === 'controls' ? (
                      <ControlsSettings session={session} />
                    ) : mode === 'network' ? (
                      <NetworkSettings key={to} session={session} />
                    ) : mode === 'software' ? (
                      <SoftwareSettings key={to} session={session} />
                    ) : mode === 'access-share' ? (
                      <AccessSharingPage key={`${to}:${mode}`} session={session} devices={Object.values(client.peers).filter((peer) => peer.publicKey !== DEMO_DEVICE_PUBLIC_KEY)} />
                    ) : mode === 'access' ? (
                      <AccessSettings session={session} />
                    ) : mode === 'developer' ? (
                      <DeveloperSettings session={session} onboardingReset={onboardingReset} />
                    ) : mode === 'params' ? (
                      features.show.parameters ? (
                        <ParameterEditor key={`params:${to}`} client={client} device={to} disabled={deviceControlsDisabled || !features.parameters} />
                      ) : (
                        <UnavailableFeature />
                      )
                    ) : mode === 'cabana' ? (
                      features.show.live ? (
                        <LiveCabana key={to} client={client} device={to} connected={relayDeviceConnected && features.live} deviceConnected={deviceHome.connected} localVideo={features.localVideo} />
                      ) : (
                        <UnavailableFeature />
                      )
                    ) : mode === 'ssh' ? (
                      <BrowserSsh
                        key={to}
                        client={client}
                        busy={deviceBusy}
                        terminalEnabled={deviceDataFresh && asBool(session.settings.shownSettings.AppTerminalEnabled)}
                        disabled={deviceControlsDisabled}
                        devicePublicKey={selectedPeer?.publicKey}
                        colorScheme={resolvedTheme}
                      />
                    ) : null}
                  </Suspense>
                </section>
              )}
            </DeviceWorkspace>
        {routesOpen ? (
          <Suspense fallback={null}>
            <RecordedRoutes owner={selectedPeer.publicKey} appClient={client} connected={relayDeviceConnected || bluetoothConnected} uploads={features.routeUpload} active onBack={closeRoutes}>
              {renderRoutes}
            </RecordedRoutes>
          </Suspense>
        ) : null}
      </div>
    </main>
  )
}
