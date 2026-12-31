import { Settings } from 'lucide-react'
import { ViewSwitch } from './driving-hud.tsx'
import { type CSSProperties, lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { DeviceHome, type DeviceHomeInfo } from './device-home.tsx'
import NavigationHome from './navigation.tsx'
import { Button } from './ui.tsx'
import type { CameraName } from './webrtc.ts'
import './device-workspace.css'
import { OnboardingStatus, StackBranches } from './device-methods.ts'
import { deviceErrorMessage } from './device-errors.ts'
import type { DeviceRegistrationState } from './use-device-registration.ts'
import { serverUrls, usesHostedServices } from './server-urls.ts'

export type DeviceTab = 'home' | 'routes' | 'settings'

// Live video, setup, and sign-up load on first use, not with the shell.
const DeviceView = lazy(() => import('./device-view.tsx').then((module) => ({ default: module.DeviceView })))
const ProgramSetup = lazy(() => import('./onboarding.tsx').then((module) => ({ default: module.ProgramSetup })))
const ServiceRegistration = lazy(() => import('./service-registration.tsx').then((module) => ({ default: module.ServiceRegistration })))
const ChooseSoftware = lazy(() => import('./software-install.tsx').then((module) => ({ default: module.ChooseSoftware })))

const CAMERAS = ['road', 'wideRoad', 'driver'] as const

const workspaceLayout = (width: number, height: number) => {
  const carBrowser = /Tesla|QtCarBrowser/i.test(navigator.userAgent)
  if (width < 700 && !carBrowser) return 'phone'
  if (width >= 1200 && !carBrowser && !matchMedia('(pointer: coarse)').matches) return 'desktop'
  return width >= 900 && height >= 600 && width > height ? 'tablet-sidebar' : 'tablet'
}

type Props = {
  enabled: boolean
  children: (actions: { onboardingReset: ReactNode }) => ReactNode
  /** Receives the Map and Camera switch, shown on Home. */
  header: (homeView: ReactNode) => ReactNode
  /** First setup step without software: connect the device to Wi-Fi. */
  wifiSetup: (onContinue: () => void) => ReactNode
  client: AppClient
  device: string
  registration: DeviceRegistrationState
  /** Busy reason the device reports. Restricted actions wait until it clears. */
  busy?: string
  networkConnected: boolean
  home: DeviceHomeInfo
  /** Receives the element that shows the selected route. */
  routePreviewRef: (element: HTMLDivElement | null) => void
  /** Selected route and focus revision. Empty without a selected route. */
  routeSelection: string
  onRoute: (route?: string) => void
  onSettings: (section?: 'software' | 'network') => void
  onShare?: () => void
  /** Called after software was installed or removed. */
  onSoftwareChange: () => void
  /** getCapabilities failed, so program features stay hidden. */
  capabilitiesError?: string
  personality: { value?: number; disabled: boolean; onChange: (value: number) => void }
  activeTab: DeviceTab
  onTab: (tab: DeviceTab) => void
}

export function DeviceWorkspace({ enabled, children, header, wifiSetup, client, device, registration, networkConnected, busy, home, routePreviewRef, routeSelection, onRoute, onSettings, onShare, onSoftwareChange, capabilitiesError, personality, activeTab, onTab }: Props) {
  const features = home.features
  // The program reports terms and training in its live state. A reply to a setup action applies until a newer snapshot arrives.
  const [setupReply, setSetupReply] = useState<{ status: OnboardingStatus; at: number }>()
  const reportedSetup = useMemo(() => OnboardingStatus.safeParse(home.liveState?.onboarding), [home.liveState?.onboarding])
  const setupSettled =
    !!setupReply &&
    reportedSetup.success &&
    reportedSetup.data.complete === setupReply.status.complete &&
    reportedSetup.data.termsAccepted === setupReply.status.termsAccepted
  const setup = !features?.onboarding
    ? undefined
    : setupReply && !setupSettled && Date.now() - setupReply.at < 5000
      ? setupReply.status
      : reportedSetup.success
        ? reportedSetup.data
        : undefined
  const { registered, error: registrationError } = registration
  const applySetup = (status: OnboardingStatus) => setSetupReply({ status, at: Date.now() })
  const [setupError, setSetupError] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const softwareMissing = enabled && home.stack === null
  const [setupStep, setSetupStep] = useState<'wifi' | 'software'>(() => (networkConnected ? 'software' : 'wifi'))
  const previousMissing = useRef(softwareMissing)
  const installing = home.stackInstall?.state === 'installing'
  useEffect(() => {
    if (installing) setSetupStep('software')
  }, [installing])
  useEffect(() => {
    if (softwareMissing && !previousMissing.current) setSetupStep(networkConnected ? 'software' : 'wifi')
    previousMissing.current = softwareMissing
  }, [softwareMissing, networkConnected])
  const setupRequired = enabled && home.connected && !softwareMissing && setup?.complete === false
  // Service sign-up is device-level: the VamOS agent signs the proof, so it needs no program.
  const registrationRequired = enabled && home.connected && usesHostedServices(serverUrls) && registered === false
  useEffect(() => {
    if (setupRequired && setup && activeTab !== 'home') onTab('home')
  }, [setupRequired, setup, activeTab, onTab])
  const resetSetup = async () => {
    if (!window.confirm('Reset terms and training? You will need to accept the terms and complete training again before using this device.')) return
    setResetBusy(true)
    try {
      applySetup(OnboardingStatus.parse(await client.callMethod(device, 'setOnboarding', { onboarding: null })))
      onTab('home')
    } catch (error) {
      setSetupError(deviceErrorMessage(error))
    } finally {
      setResetBusy(false)
    }
  }
  const area = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const previewTarget = useRef(routePreviewRef)
  previewTarget.current = routePreviewRef
  const previewElement = useCallback((element: HTMLDivElement | null) => {
    previewRef.current = element
    previewTarget.current(element)
  }, [])
  const storageKey = `asius:home-view:${device}`
  const [preferences, setPreferences] = useState(() => {
    let saved: { view?: unknown; camera?: unknown; roadCamera?: unknown } | null = null
    try {
      saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    } catch {
      // Use the initial view if storage is unavailable or invalid.
    }
    const view: 'map' | 'camera' = saved?.view === 'camera' ? 'camera' : 'map'
    const camera: CameraName = saved?.camera === 'driver' || saved?.camera === 'wideRoad' ? saved.camera : 'road'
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
  const chooseCamera = (camera: CameraName) => setPreferences(previous => ({ ...previous, camera, roadCamera: camera === 'driver' ? previous.roadCamera : camera }))
  const swipeCamera = (step: 1 | -1) => chooseCamera(CAMERAS[Math.min(CAMERAS.length - 1, Math.max(0, CAMERAS.indexOf(liveCamera) + step))])
  const cycleCamera = () => chooseCamera(CAMERAS[(CAMERAS.indexOf(liveCamera) + 1) % CAMERAS.length])
  const [layout, setLayout] = useState(() => workspaceLayout(window.innerWidth, window.innerHeight))
  const sidebar = layout === 'desktop' || layout === 'tablet-sidebar'
  const [sidebarElement, setSidebarElement] = useState<HTMLElement | null>(null)
  const [headerHeight, setHeaderHeight] = useState(76)
  const showHome = setupRequired || activeTab === 'home'
  const [homeOpened, setHomeOpened] = useState(showHome)
  useEffect(() => {
    if (showHome || sidebar) setHomeOpened(true)
  }, [showHome, sidebar])
  // Home keeps the full driving layout (map, camera switch, search, controls) whenever software is
  // installed or not yet known, and hides them only when no software is installed or a running program omits them.
  const drivingHome = !softwareMissing
  const liveVisible = drivingHome && (features ? features.show.live : true)
  const showLive = !setupRequired && showHome && view === 'camera' && liveVisible
  const showRoute = activeTab === 'routes' && !!routeSelection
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
    onboardingReset: !features?.onboarding ? null : (
      <div className="settings-footer">
        <Button variant="secondary" className="w-full" disabled={!home.connected || resetBusy || !!busy} onClick={() => void resetSetup()}>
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
  const scrollHomeTop = () => {
    area.current?.querySelector('.navigation-home')?.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  const viewSwitch = showHome && liveVisible && !setupRequired && !registrationRequired ? (
    <ViewSwitch
      view={view}
      label="Top view"
      onMap={() => {
        setView('map')
        scrollHomeTop()
      }}
      onCamera={() => {
        if (view === 'camera') cycleCamera()
        else setView('camera')
        scrollHomeTop()
      }}
    />
  ) : null
  const headerRight =
    softwareMissing && showHome && !registrationRequired ? (
      <Button variant="secondary" className="min-h-9 px-3 text-sm" onClick={() => onSettings()}>
        <Settings size={16} aria-hidden="true" />
        Settings
      </Button>
    ) : sidebar ? null : (
      viewSwitch
    )
  return (
    <div
      className={`device-workspace ${showHome && landscape && !sidebar ? 'workspace-landscape' : ''} ${sidebar && drivingHome ? 'workspace-sidebar' : ''} workspace-${layout} ${showLive ? 'workspace-playing' : 'workspace-home'}`}
      style={{ '--device-header-height': `${headerHeight}px` } as CSSProperties}
    >
      <div ref={area} className="device-page-area">
        <header ref={headerRef} className="device-original-header px-4 pt-[calc(.75rem+var(--safe-area-inset-top,env(safe-area-inset-top)))] pb-2">
          {header(headerRight)}
        </header>
        {registrationRequired && showHome ? (
          <Suspense fallback={null}>
            <ServiceRegistration key={device} client={client} device={device} connected={home.connected} onRegistered={registration.complete} />
          </Suspense>
        ) : softwareMissing && showHome && setupStep === 'wifi' && !installing ? (
          // Without a program, Home is the full-screen setup: Wi-Fi first, then the software, as on the comma four.
          wifiSetup(() => setSetupStep('software'))
        ) : softwareMissing && showHome ? (
          <Suspense fallback={null}>
          <ChooseSoftware
            key={device}
            connected={home.connected}
            busy={busy}
            progress={home.stackInstall}
            branches={async (url) => StackBranches.parse(await client.callMethod(device, 'getStackBranches', { url }, 70_000))}
            install={(url, branch) => client.callMethod(device, 'installStack', { url, ...(branch ? { branch } : {}) }, 900_000)}
            onInstalled={onSoftwareChange}
            onNetwork={() => setSetupStep('wifi')}
          />
          </Suspense>
        ) : null}
        {drivingHome && !setupRequired && !registrationRequired && homeOpened ? (
          <NavigationHome
            key={device}
            client={client}
            device={device}
            home={home}
            active={showHome}
            sidebar={sidebar ? sidebarElement : null}
            viewSwitch={sidebar ? viewSwitch : null}
            camera={showLive}
            search={features ? features.show.navigation : true}
            searchReady={!!features?.navigation}
            liveCamera={liveCamera}
            onSwipeView={liveVisible ? setView : undefined}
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
            liveView={
              showLive ? (
                <Suspense fallback={null}>
                  <DeviceView client={client} device={device} networkConnected={networkConnected} home={home} camera={liveCamera} onControls={onSettings} />
                </Suspense>
              ) : undefined
            }
          >
            <DeviceHome info={home} onControls={onSettings} onRoutes={onRoute} onShare={onShare} personality={personality} />
          </NavigationHome>
        ) : null}
        {capabilitiesError && !features?.known && showHome ? (
          <p className="px-5 py-3 text-sm text-[var(--sheet-muted)]" role="alert">
            {capabilitiesError}
          </p>
        ) : null}
        {registrationError && showHome ? (
          <p className="px-5 py-3 text-sm text-[var(--sheet-muted)]" role="status">
            {registrationError}
          </p>
        ) : null}
        {setupRequired && !registrationRequired && showHome && setup ? (
          <>
            <Suspense fallback={null}>
              <ProgramSetup key={device} client={client} device={device} status={setup} home={home} connected={home.connected} networkConnected={networkConnected} onChange={applySetup} />
            </Suspense>
            {setupError ? (
              <p className="px-5 pb-4" role="alert">
                {setupError}
              </p>
            ) : null}
          </>
        ) : showHome ? null : showRoute ? (
          <section className="device-visual" aria-label="Route viewer">
            <div ref={previewElement} className="device-route-preview" tabIndex={-1} />
          </section>
        ) : (
          <div className="device-page" role="region" aria-label={`${activeTab === 'routes' ? 'Routes' : 'Settings'} page`}>
            {content}
          </div>
        )}
      </div>
      {sidebar && drivingHome && !setupRequired && !registrationRequired ? <aside ref={setSidebarElement} className="device-sidebar" aria-label="Device sidebar" /> : null}
    </div>
  )
}
