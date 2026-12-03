import { BackButton } from './page-back.tsx'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { routePath } from './route-location.ts'
import { Bluetooth, ChevronDown, LoaderCircle } from 'lucide-react'
import { DeviceWorkspace } from './device-workspace.tsx'
import { AsiusBluetoothTransport } from './bluetooth.ts'
import { type AppClient, deviceModelName } from './app-client.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { DeviceStatusSummary } from './device-home.tsx'
import { Routes } from './hosted-routes.tsx'
import { Landing } from './landing.tsx'
import { Button, Popover } from './ui.tsx'
import { peerDisplayName } from './app-state.ts'
import { BluetoothErrorMessage, AppHeader, DevicePickerMenu } from './app-layout.tsx'
import { asBool } from './settings-format.tsx'
import { useAppSession } from './use-app-session.ts'
import { useDeviceRegistration } from './use-device-registration.ts'
import { InternetConnection } from './internet-connection.tsx'

const ParameterEditor = lazy(() => import('./parameter-editor.tsx').then((module) => ({ default: module.ParameterEditor })))
const BrowserSsh = lazy(() => import('./browser-ssh.tsx').then((module) => ({ default: module.BrowserSsh })))
const DeveloperSettings = lazy(() => import('./developer-page.tsx').then((module) => ({ default: module.DeveloperSettings })))
const AccessSettings = lazy(() => import('./access-page.tsx').then((module) => ({ default: module.AccessSettings })))
const AccessSharingPage = lazy(() => import('./access-page.tsx').then((module) => ({ default: module.AccessSharingPage })))
const SoftwareSettings = lazy(() => import('./software-page.tsx').then((module) => ({ default: module.SoftwareSettings })))
const NetworkSettings = lazy(() => import('./network-page.tsx').then((module) => ({ default: module.NetworkSettings })))
const ControlsSettings = lazy(() => import('./controls-page.tsx').then((module) => ({ default: module.ControlsSettings })))
const SettingsMenu = lazy(() => import('./device-settings-page.tsx').then((module) => ({ default: module.SettingsMenu })))
const AppSettingsPage = lazy(() => import('./app-settings-page.tsx').then((module) => ({ default: module.AppSettingsPage })))
const PairingPage = lazy(() => import('./pairing-page.tsx').then((module) => ({ default: module.PairingPage })))
const LiveCabana = lazy(() => import('./live-cabana.tsx'))
export function AppShell(props: { client: AppClient; onIdentityReset: (client: AppClient) => void }) {
  const session = useAppSession(props)
  const {
    activeTab,
    athenaDeviceConnected,
    bleDevices,
    bluetoothAvailable,
    bluetoothConnected,
    client,
    deviceControlsDisabled,
    deviceDataFresh,
    deviceHome,
    ignitionOff,
    location,
    mode,
    navigate,
    pageTitle,
    pairPage,
    params,
    peers,
    resolvedTheme,
    retryBluetooth,
    selectPeer,
    selectedBluetoothState,
    selectedPeer,
    setMode,
    standalonePage,
    status,
    to,
    updatingDeviceData,
  } = session
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false)
  const [bluetoothMenuOpen, setBluetoothMenuOpen] = useState(false)
  const registration = useDeviceRegistration(to, !standalonePage && !!selectedPeer)
  const contentRef = useRef<HTMLElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the scroll position when either route context changes
  useEffect(() => {
    const content = contentRef.current
    content?.scrollTo({ top: 0 })
  }, [mode, to, location.hash, location.key])

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the connection details when navigating
  useEffect(() => setBluetoothMenuOpen(false), [location.pathname])

  const connectionStatus = (
    <div className="device-connection-icons relative flex h-11 shrink-0 items-center">
      <InternetConnection
        key={`${to}:${location.pathname}`}
        connected={athenaDeviceConnected}
        bluetoothConnected={bluetoothConnected}
        registration={registration}
        onSetup={() => {
          setBluetoothMenuOpen(false)
          setDeviceMenuOpen(false)
          setMode('overview')
        }}
      />
      {bluetoothAvailable ? (
        <>
          <Button
            aria-label="Bluetooth connection"
            aria-expanded={bluetoothMenuOpen}
            title={bluetoothConnected ? 'Bluetooth connected' : selectedBluetoothState?.connecting ? 'Connecting Bluetooth' : 'Bluetooth disconnected'}
            className={`relative z-20 grid size-11 shrink-0 touch-manipulation place-items-center rounded-full ${bluetoothConnected || selectedBluetoothState?.connecting ? 'text-sky-400' : 'text-zinc-500'} active:bg-white/10`}
            onClick={() => setBluetoothMenuOpen((open) => !open)}
          >
            {selectedBluetoothState?.connecting && !bluetoothConnected ? <LoaderCircle size={21} strokeWidth={2.25} className="animate-spin [animation-duration:700ms]" /> : <Bluetooth size={20} strokeWidth={1.75} />}
          </Button>
          <Popover
            ariaLabel="Bluetooth details"
            open={bluetoothMenuOpen}
            onClose={() => setBluetoothMenuOpen(false)}
            className="absolute right-0 top-[calc(100%+0.5rem)] z-20 w-64 rounded-2xl border border-white/10 bg-zinc-900 p-4 shadow-xl"
          >
            <div role="status" className="text-sm font-semibold">
              {bluetoothConnected ? 'Bluetooth connected' : selectedBluetoothState?.connecting ? 'Connecting Bluetooth…' : 'Bluetooth disconnected'}
            </div>
            {selectedBluetoothState?.error ? <BluetoothErrorMessage message={selectedBluetoothState.error} detail={selectedBluetoothState.errorDetail} /> : null}
            {!bluetoothConnected && !selectedBluetoothState?.connecting ? (
              <>
                {(!bleDevices[to] || (!client.native && !AsiusBluetoothTransport.canReconnect(bleDevices[to]))) && <p className="mt-2 text-xs text-zinc-400">Select your device to reconnect Bluetooth.</p>}
                <Button variant="primary" className="mt-3 w-full" onClick={retryBluetooth} disabled={!to}>
                  Connect Bluetooth
                </Button>
              </>
            ) : null}
          </Popover>
        </>
      ) : null}
    </div>
  )

  if ((location.pathname === '/' && !selectedPeer) || (mode === 'pair' && !pairPage && !location.hash)) {
    return (
      <Landing
        bluetoothAvailable={bluetoothAvailable}
        onBluetooth={() => navigate('/pair/bluetooth')}
        onScanQR={() => navigate('/pair/qr')}
        onShowQR={() => navigate('/pair/phone')}
        hasDevice={peers.some((peer) => peer !== DEMO_DEVICE_PUBLIC_KEY)}
        onBack={mode === 'pair' || selectedPeer ? () => navigate(to ? `/${to}` : '/') : undefined}
        onDemo={() => window.location.assign('/pair/demo')}
      />
    )
  }

  return (
    <main className={`device-app theme-${resolvedTheme} h-[100dvh] overflow-hidden bg-[#09090b] font-sans text-zinc-100`}>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#09090b]">
        {standalonePage ? (
          <header className="standalone-page-header">
            <div className="device-panel-header">
              <BackButton label={mode === 'pair' ? 'Back to pairing options' : 'Back to Home'} onClick={() => navigate(mode === 'pair' ? '/pair' : to ? `/${to}` : '/')} />
              <h1>{pageTitle}</h1>
            </div>
          </header>
        ) : null}

        <Routes owner={!standalonePage ? selectedPeer?.publicKey : undefined} appClient={client} connected={athenaDeviceConnected || bluetoothConnected} active={mode === 'routes'} onBack={() => setMode('overview')}>
          {({ selector: routeSelector, preview: routePreview, selection: routeSelection }) => (
            <DeviceWorkspace
              routePreview={routePreview}
              routeSelection={routeSelection}
              key={to}
              enabled={!standalonePage && !!selectedPeer}
              client={client}
              device={to}
              registration={registration}
              networkConnected={athenaDeviceConnected}
              home={deviceHome}
              ignitionOff={ignitionOff}
              onSettings={(section) => setMode(section === 'software' ? 'software' : section === 'network' ? 'network' : 'device-settings')}
              onRoute={(route) => navigate(route ? routePath(to!, route) : `/${to}/routes`)}
              activeTab={activeTab}
              onTab={(tab) => setMode(tab === 'home' ? 'overview' : tab === 'settings' ? 'device-settings' : tab)}
              header={
                <div className="relative">
                  <AppHeader
                    stats={deviceDataFresh}
                    title={
                      <Button className="flex max-w-full items-center gap-1 text-left outline-none" onClick={() => setDeviceMenuOpen((open) => !open)}>
                        <span className="truncate">{selectedPeer ? peerDisplayName(selectedPeer) : 'Select device'}</span>
                        <ChevronDown size={20} className={`shrink-0 transition ${deviceMenuOpen ? 'rotate-180' : ''}`} />
                      </Button>
                    }
                    subtitle={
                      deviceDataFresh ? (
                        <DeviceStatusSummary key={to} info={deviceHome} />
                      ) : (
                        <Button className="flex min-w-0 items-center gap-1.5 text-left outline-none" onClick={() => setDeviceMenuOpen((open) => !open)}>
                          <span className="truncate">{status === 'connected' || status === 'connecting' ? 'Connecting' : 'Not connected'}</span>
                          {updatingDeviceData ? <LoaderCircle aria-label="Updating device data" size={13} className="shrink-0 animate-spin text-zinc-400" /> : null}
                        </Button>
                      )
                    }
                    icon={
                      <Button
                        aria-label="Device home"
                        className="grid size-full place-items-center"
                        onClick={() => {
                          setDeviceMenuOpen(false)
                          setMode('overview')
                        }}
                      >
                        <img src="/asius-logo.svg" alt="Asius" className="size-8 brightness-0 invert" />
                      </Button>
                    }
                    rightSide={connectionStatus}
                  />

                  {deviceMenuOpen ? (
                    <DevicePickerMenu
                      peers={peers}
                      selected={to}
                      nameFor={(peer) => peerDisplayName(client.peers[peer])}
                      modelFor={(peer) => deviceModelName(client.peers[peer].deviceType)}
                      onClose={() => setDeviceMenuOpen(false)}
                      onSelect={(peer) => {
                        selectPeer(peer)
                        setDeviceMenuOpen(false)
                        setMode('overview')
                      }}
                      onPair={() => {
                        setDeviceMenuOpen(false)
                        setMode('pair')
                      }}
                    />
                  ) : null}
                </div>
              }
            >
              {({ resetOnboarding }) => (
                <section
                  ref={contentRef}
                  className={`app-content ${mode === 'overview' ? 'overview-content' : mode === 'routes' ? 'routes-content' : ''} flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto px-4 pb-8 ${mode === 'overview' ? 'pt-0' : 'pt-4'}`}
                >
                  {!standalonePage && mode !== 'routes' ? (
                    <div className="device-panel-header">
                      {activeTab === 'settings' ? (
                        <BackButton
                          label={
                            mode === 'access-scan' || mode === 'access-qr'
                              ? 'Back to Access'
                              : mode === 'device-settings'
                                ? 'Back to Home'
                                : mode === 'ssh' || mode === 'params' || mode === 'cabana'
                                  ? 'Back to developer'
                                  : 'Back to settings'
                          }
                          onClick={() =>
                            setMode(mode === 'access-scan' || mode === 'access-qr' ? 'access' : mode === 'device-settings' ? 'overview' : mode === 'ssh' || mode === 'params' || mode === 'cabana' ? 'developer' : 'device-settings')
                          }
                        />
                      ) : null}
                      <h1>{pageTitle}</h1>
                    </div>
                  ) : null}
                  <Suspense fallback={<LoaderCircle size={20} className="animate-spin" aria-label="Loading page" />}>
                    {mode === 'pair' ? (
                      <PairingPage session={session} />
                    ) : mode === 'app-settings' ? (
                      <AppSettingsPage session={session} />
                    ) : !selectedPeer || mode === 'overview' ? null : mode === 'routes' ? (
                      routeSelector
                    ) : mode === 'device-settings' ? (
                      <SettingsMenu session={session} />
                    ) : mode === 'controls' ? (
                      <ControlsSettings session={session} />
                    ) : mode === 'network' ? (
                      <NetworkSettings session={session} />
                    ) : mode === 'software' ? (
                      <SoftwareSettings key={to} session={session} />
                    ) : mode === 'access-scan' || mode === 'access-qr' ? (
                      <AccessSharingPage key={`${to}:${mode}`} session={session} />
                    ) : mode === 'access' ? (
                      <AccessSettings session={session} />
                    ) : mode === 'developer' ? (
                      <DeveloperSettings session={session} resetOnboarding={resetOnboarding} />
                    ) : mode === 'params' ? (
                      <ParameterEditor key={`params:${to}`} client={client} device={to} disabled={deviceControlsDisabled} ignitionOff={ignitionOff} />
                    ) : mode === 'cabana' ? (
                      <LiveCabana key={to} client={client} device={to} connected={athenaDeviceConnected} />
                    ) : mode === 'ssh' ? (
                      <BrowserSsh
                        client={client}
                        ignitionOff={ignitionOff}
                        terminalEnabled={deviceDataFresh && asBool(params.AppTerminalEnabled)}
                        disabled={deviceControlsDisabled}
                        devicePublicKey={selectedPeer?.publicKey}
                        colorScheme={resolvedTheme}
                      />
                    ) : null}
                  </Suspense>
                </section>
              )}
            </DeviceWorkspace>
          )}
        </Routes>
      </div>
    </main>
  )
}
