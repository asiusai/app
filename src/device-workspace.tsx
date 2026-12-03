import { Camera, House, Map as MapIcon, Route, Settings } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { DeviceHome, type DeviceHomeInfo } from './device-home.tsx'
import { DeviceView } from './device-view.tsx'
import NavigationHome from './navigation.tsx'
import { Button } from './ui.tsx'
import type { AthenaCamera } from './webrtc.ts'
import './device-workspace.css'
import { SetupPages } from './onboarding.tsx'
import { OnboardingStatus, OPENPILOT_METHODS } from './openpilot-methods.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import type { DeviceRegistrationState } from './use-device-registration.ts'
import { serverUrls, usesHostedServices } from './server-urls.ts'

export type DeviceTab = 'home' | 'routes' | 'settings'

const CAMERAS = ['road', 'wideRoad', 'driver'] as const

const workspaceLayout = (width: number, height: number) => {
  const carBrowser = /Tesla|QtCarBrowser/i.test(navigator.userAgent)
  if (width < 700 && !carBrowser) return 'phone'
  if (width >= 1200 && !carBrowser && !matchMedia('(pointer: coarse)').matches) return 'desktop'
  return width >= 900 && height >= 600 && width > height ? 'tablet-sidebar' : 'tablet'
}

type Props = {
  enabled: boolean
  children: (actions: { resetOnboarding: ReactNode }) => ReactNode
  /** Receives the Map and Camera switch, shown on Home. */
  header: (homeView: ReactNode) => ReactNode
  client: AppClient
  device: string
  registration: DeviceRegistrationState
  ignitionOff: boolean
  networkConnected: boolean
  home: DeviceHomeInfo
  routePreview: ReactNode
  routeSelection: string
  onRoute: (route?: string) => void
  onSettings: (section?: 'software' | 'network') => void
  onShare: () => void
  personality: { value?: number; disabled: boolean; onChange: (value: number) => void }
  activeTab: DeviceTab
  onTab: (tab: DeviceTab) => void
}

export function DeviceWorkspace({ enabled, children, header, client, device, registration, networkConnected, ignitionOff, home, routePreview, routeSelection, onRoute, onSettings, onShare, personality, activeTab, onTab }: Props) {
  const [setup, setSetup] = useState<OnboardingStatus>()
  const { registered, error: registrationError } = registration
  const setupRevision = useRef(0)
  const applySetup = (value: OnboardingStatus) => {
    setupRevision.current++
    setSetup(value)
  }
  const [setupError, setSetupError] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const setupRequired = enabled && home.connected && setup?.complete === false
  useEffect(() => {
    if (!enabled || !home.connected) return
    let stopped = false
    let versions: { termsVersion: string; trainingVersion: string } | undefined
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const revision = setupRevision.current
      try {
        const [required, params] = await Promise.all([
          versions ?? client.callMethod(device, 'getVersion').then((result) => OPENPILOT_METHODS.getVersion.result.parse(result)),
          client.callMethod(device, 'getParams', { names: ['HasAcceptedTerms', 'CompletedTrainingVersion'] }),
        ])
        versions = required
        const values = params as Record<string, unknown>
        const termsAccepted = values.HasAcceptedTerms === required.termsVersion
        const trainingCompleted = values.CompletedTrainingVersion === required.trainingVersion
        const result = { termsVersion: required.termsVersion, trainingVersion: required.trainingVersion, termsAccepted, trainingCompleted, complete: termsAccepted && trainingCompleted }
        if (!stopped && revision === setupRevision.current) {
          setSetup(result)
          setSetupError('')
        }
      } catch (error) {
        if (!stopped) setSetupError(String(error))
      }
      if (!stopped) timer = setTimeout(poll, 3000)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [client, device, enabled, home.connected])
  useEffect(() => {
    if (setupRequired && setup && activeTab !== 'home') onTab('home')
  }, [setupRequired, setup, activeTab, onTab])
  const resetSetup = async () => {
    if (!window.confirm('Reset terms and training? You will need to accept the terms and complete training again before using this device.')) return
    setResetBusy(true)
    try {
      applySetup(OnboardingStatus.parse(await client.callMethod(device, 'resetOnboarding')))
      onTab('home')
    } catch (error) {
      setSetupError(String(error))
    } finally {
      setResetBusy(false)
    }
  }
  const area = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const storageKey = `asius:home-view:${device}`
  const [preferences, setPreferences] = useState(() => {
    let saved: { view?: unknown; camera?: unknown; roadCamera?: unknown } | null = null
    try {
      saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    } catch {
      // Use the initial view if storage is unavailable or invalid.
    }
    const view: 'map' | 'camera' = saved?.view === 'camera' ? 'camera' : 'map'
    const camera: AthenaCamera = saved?.camera === 'driver' || saved?.camera === 'wideRoad' ? saved.camera : 'road'
    const roadCamera: 'road' | 'wideRoad' = (camera === 'driver' && saved?.roadCamera === 'wideRoad') || camera === 'wideRoad' ? 'wideRoad' : 'road'
    return { view, camera, roadCamera }
  })
  const { view, camera: liveCamera, roadCamera } = preferences
  useEffect(() => {
    if (!device) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(preferences))
    } catch {
      // Keep using the selected view in memory.
    }
  }, [device, preferences, storageKey])
  const setView = (view: 'camera' | 'map') => setPreferences(previous => ({ ...previous, view }))
  const chooseCamera = (camera: AthenaCamera) => setPreferences(previous => ({ ...previous, camera, roadCamera: camera === 'driver' ? previous.roadCamera : camera }))
  const swipeCamera = (step: 1 | -1) => chooseCamera(CAMERAS[Math.min(CAMERAS.length - 1, Math.max(0, CAMERAS.indexOf(liveCamera) + step))])
  const cycleCamera = () => chooseCamera(CAMERAS[(CAMERAS.indexOf(liveCamera) + 1) % CAMERAS.length])
  const [layout, setLayout] = useState(() => workspaceLayout(window.innerWidth, window.innerHeight))
  const sidebar = layout === 'desktop' || layout === 'tablet-sidebar'
  const [headerHeight, setHeaderHeight] = useState(76)
  const showHome = setupRequired || activeTab === 'home'
  const registrationRequired = home.connected && !!setup && enabled && device !== DEMO_DEVICE_PUBLIC_KEY && usesHostedServices(serverUrls) && registered !== true
  const [homeOpened, setHomeOpened] = useState(showHome)
  useEffect(() => {
    if (showHome || sidebar) setHomeOpened(true)
  }, [showHome, sidebar])
  const showLive = !setupRequired && showHome && view === 'camera'
  const showRoute = activeTab === 'routes' && !!routePreview
  const [landscape, setLandscape] = useState(() => matchMedia('(orientation: landscape) and (pointer: coarse)').matches)
  useEffect(() => {
    const orientation = matchMedia('(orientation: landscape) and (pointer: coarse)')
    const change = () => setLandscape(orientation.matches)
    orientation.addEventListener('change', change)
    return () => orientation.removeEventListener('change', change)
  }, [])

  useLayoutEffect(() => {
    if (!enabled || !area.current || !headerRef.current) return
    const measure = () => {
      setHeaderHeight(headerRef.current!.offsetHeight)
      setLayout(workspaceLayout(area.current!.clientWidth, area.current!.clientHeight))
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(area.current)
    resize.observe(headerRef.current)
    const pointer = matchMedia('(pointer: coarse)')
    pointer.addEventListener('change', measure)
    return () => {
      resize.disconnect()
      pointer.removeEventListener('change', measure)
    }
  }, [enabled])
  useEffect(() => {
    if (!showRoute || !routeSelection) return
    previewRef.current?.scrollTo({ top: 0 })
    previewRef.current?.focus({ preventScroll: true })
  }, [showRoute, routeSelection])

  const content = children({
    resetOnboarding: (
      <div className="settings-footer">
        <Button variant="secondary" className="w-full" disabled={!home.connected || resetBusy || !ignitionOff} onClick={() => void resetSetup()}>
          {resetBusy ? 'Resetting…' : 'Reset terms and training'}
        </Button>
        {setupError ? (
          <p className="mt-2 text-sm text-red-400" role="alert">
            {setupError}
          </p>
        ) : null}
      </div>
    ),
  })
  if (!enabled) return <div className="flex min-h-0 flex-1 flex-col">{content}</div>
  return (
    <div
      className={`device-workspace ${showHome && landscape && !sidebar ? 'workspace-landscape' : ''} ${sidebar ? 'workspace-sidebar' : ''} workspace-${layout} ${showLive ? 'workspace-playing' : 'workspace-home'}`}
      style={{ '--device-header-height': `${headerHeight}px` } as CSSProperties}
    >
      <div ref={area} className="device-page-area">
        <header ref={headerRef} className="device-original-header px-4 pt-[calc(.75rem+var(--safe-area-inset-top,env(safe-area-inset-top)))] pb-2">
          {header(
            showHome && !setupRequired && !registrationRequired ? (
              <div className="home-view-switch" role="group" aria-label="Top view">
                <Button className="icon-frame" aria-label="Map" aria-pressed={view === 'map'} title="Map" onClick={() => setView('map')}>
                  <MapIcon size={18} />
                </Button>
                <Button className="icon-frame" aria-label="Camera" aria-pressed={view === 'camera'} title="Camera" onClick={() => (view === 'camera' ? cycleCamera() : setView('camera'))}>
                  <Camera size={18} />
                </Button>
              </div>
            ) : null,
          )}
        </header>
        {!setupRequired && !registrationRequired && homeOpened ? (
          <NavigationHome
            key={device}
            client={client}
            device={device}
            home={home}
            active={showHome}
            camera={showLive}
            liveCamera={liveCamera}
            onSwipeCamera={swipeCamera}
            onCycleCamera={cycleCamera}
            onDriverCamera={() => {
              if (showLive && liveCamera === 'driver') chooseCamera(roadCamera)
              else {
                setView('camera')
                chooseCamera('driver')
              }
            }}
            onNavigate={() => {
              if (activeTab !== 'home') onTab('home')
            }}
            liveView={showLive ? <DeviceView client={client} device={device} networkConnected={networkConnected} home={home} camera={liveCamera} onControls={onSettings} /> : undefined}
          >
            <DeviceHome info={home} onControls={onSettings} onRoutes={onRoute} onShare={onShare} personality={personality} />
          </NavigationHome>
        ) : null}
        {registrationError && showHome ? (
          <p className="px-5 py-3 text-sm text-[var(--sheet-muted)]" role="status">
            {registrationError}
          </p>
        ) : null}
        {(setupRequired || registrationRequired) && showHome && setup && home.connected ? (
          <>
            <SetupPages
              key={device}
              client={client}
              device={device}
              registered={registered === true}
              registrationRequired={registrationRequired}
              onRegistered={registration.complete}
              status={setup}
              connected={home.connected}
              onChange={applySetup}
            />
            {setupError ? (
              <p className="px-5 pb-4" role="alert">
                {setupError}
              </p>
            ) : null}
          </>
        ) : showHome ? null : showRoute ? (
          <section className="device-visual" aria-label="Route viewer">
            <div ref={previewRef} className="device-route-preview" tabIndex={-1}>
              {routePreview}
            </div>
          </section>
        ) : (
          <div className="device-page" role="region" aria-label={`${activeTab === 'routes' ? 'Routes' : 'Settings'} page`}>
            {content}
          </div>
        )}
      </div>
      {sidebar ? (
        <aside className="device-sidebar" aria-label="Device sidebar">
          <nav className="device-bottom-tabs" aria-label="Device sections">
            {(
              [
                ['home', 'Home', House],
                ['routes', 'Routes', Route],
                ['settings', 'Settings', Settings],
              ] as const
            ).map(([tab, label, Icon]) => (
              <Button
                key={tab}
                data-tab={tab}
                aria-label={label}
                aria-current={activeTab === tab ? 'page' : undefined}
                disabled={setupRequired && tab !== 'home'}
                onClick={() => {
                  if (tab === 'routes') onRoute()
                  else onTab(tab)
                }}
              >
                <Icon size={21} />
                <span>{label}</span>
              </Button>
            ))}
          </nav>
        </aside>
      ) : null}
    </div>
  )
}
