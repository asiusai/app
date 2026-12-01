import { ArrowRight, ArrowUp, ArrowUpLeft, ArrowUpRight, ChevronDown, ChevronUp, CornerUpLeft, CornerUpRight, Flag, History, LoaderCircle, MapPin, RotateCcw, RotateCw, Search, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { AppClient } from './app-client.ts'
import { DeviceHomeAlerts, type DeviceHomeInfo } from './device-home.tsx'
import { getHomeVehicleStatus } from './device-status.ts'
import { SpeedDisplay } from './speed-display.tsx'
import { HomeDriverMonitoring } from './driver-monitoring.tsx'
import { readNavigationPosition, saveNavigationPosition } from './navigation-position.ts'
import { NavigationRouteState, readDeviceRoute, readDevicePreview } from './navigation-route.ts'
import { roadSpeedLimit } from './navigation-speed-limit.ts'
import { routeDirections, type RouteDirection } from './navigation-directions.ts'
import {
  Coordinates,
  devicePosition,
  distanceLabel,
  durationLabel,
  NavigationInstruction,
  recentDestinations,
  retrieveDestination,
  searchDestinations,
  sendDestination,
  stopNavigation,
  type RoutePreview,
  type Suggestion,
  Destination,
} from './navigation-api.ts'
import { Button } from './ui.tsx'
import './navigation.css'
import { formatTime } from './time-format.ts'

const NavigationMap = lazy(() => import('./navigation-map.tsx'))
const isEnabled = (value: unknown) => value === true || value === 1 || value === '1'
const sameDestination = (a: Coordinates | undefined, b: Coordinates | undefined) => !!a && !!b && a.latitude === b.latitude && a.longitude === b.longitude
export function navigationState(home: DeviceHomeInfo, now = Date.now()) {
  const fresh = home.connected && !!home.liveState?.receivedAt && now - home.liveState.receivedAt < 5000
  const started = fresh && home.liveState?.services?.deviceState?.started === true
  const destination = Coordinates.safeParse(fresh ? home.liveState?.params?.NavDestination : undefined)
  const instruction = NavigationInstruction.safeParse(started && destination.success ? home.liveState?.services?.navInstruction : undefined)
  const position = fresh ? devicePosition(home.liveState?.services, home.liveState?.sampledAt, home.liveState?.receivedAt) : undefined
  return {
    fresh,
    started,
    destination: destination.success ? destination.data : undefined,
    instruction: instruction.success ? instruction.data : undefined,
    position,
    metric: home.liveState?.params?.IsMetric === undefined || isEnabled(home.liveState.params.IsMetric),
  }
}
function TurnIcon({ instruction }: { instruction: RouteDirection }) {
  const modifier = instruction.maneuverModifier || ''
  const Icon =
    instruction.maneuverType === 'arrive'
      ? Flag
      : /roundabout|rotary/.test(instruction.maneuverType || '')
        ? RotateCw
        : modifier === 'uturn'
          ? RotateCcw
          : modifier.includes('slight left')
            ? ArrowUpLeft
            : modifier.includes('slight right')
              ? ArrowUpRight
              : modifier.includes('left')
                ? CornerUpLeft
                : modifier.includes('right')
                  ? CornerUpRight
                  : ArrowUp
  return <Icon size={32} strokeWidth={2.5} aria-hidden="true" />
}
export function NavigationGuidance({ home, onOpen }: { home: DeviceHomeInfo; onOpen?: () => void }) {
  const { destination, instruction, metric } = navigationState(home)
  if (!destination || !instruction) return null
  const Element = onOpen ? Button : 'div'
  return (
    <Element className="navigation-guidance" onClick={onOpen} aria-label="Next turn" title={[instruction.maneuverPrimaryText, instruction.maneuverSecondaryText].filter(Boolean).join(' - ')}>
      <span className="navigation-turn">
        <TurnIcon instruction={instruction} />
      </span>
      <span className="navigation-guidance-copy">
        <strong>{distanceLabel(instruction.maneuverDistance, metric)}</strong>
        <span>{instruction.maneuverPrimaryText}</span>
      </span>
    </Element>
  )
}

function HomeDrivingHud({ home, active, speedLimit }: { home: DeviceHomeInfo; active: boolean; speedLimit?: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const vehicle = getHomeVehicleStatus({ ...home, now })
  const started = home.connected && !!home.liveState?.receivedAt && now - home.liveState.receivedAt < 5000 && home.liveState.services?.deviceState?.started === true
  return (
    <>
      <div className="home-driving-hud" aria-label="Driving status">
        <HomeDriverMonitoring state={home.liveState?.services?.driverMonitoringState} active={active && started} />
      </div>
      {vehicle?.speed !== undefined ? (
        <div className="home-speed-stack">
          {speedLimit !== undefined ? (
            <div className="home-road-speed-limit" aria-label={`Mapbox road speed limit: ${speedLimit} ${vehicle.unit}`} title={`Mapbox road speed limit: ${speedLimit} ${vehicle.unit}`}>
              <strong>{speedLimit}</strong>
            </div>
          ) : null}
          <SpeedDisplay speed={vehicle.speed} cruise={vehicle.cruise} unit={vehicle.unit} />
        </div>
      ) : null}
    </>
  )
}

type Props = {
  client: AppClient
  device: string
  home: DeviceHomeInfo
  active: boolean
  onNavigate: () => void
  onControls: (section?: 'software' | 'network') => void
  children: (navigation: ReactNode) => ReactNode
  liveView?: ReactNode
  controlsContainer?: HTMLElement | null
}
export default function NavigationHome({ client, device, home, active, onNavigate, onControls, children, liveView, controlsContainer }: Props) {
  const controlsActive = active || !!controlsContainer
  const [now, setNow] = useState(Date.now)
  const { position, destination: current, instruction: deviceInstruction, metric, fresh, started } = navigationState(home, now)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Suggestion[]>([])
  const [drawerExpanded, setDrawerExpanded] = useState(false)
  const [drawerHeight, setDrawerHeight] = useState<number>()
  const [drawerStop, setDrawerStop] = useState<'recent' | 'open'>('recent')
  const focusSearch = useRef(false)
  const collapsedHeight = useRef(156)
  const drawerDrag = useRef<{ y: number; height: number; moved: boolean; current: number }>(undefined)
  const [recent, setRecent] = useState<{ device: string; places?: Destination[]; error?: string }>()
  const [recentAttempt, setRecentAttempt] = useState(0)
  const routeState = NavigationRouteState.safeParse(fresh ? home.liveState?.navigation : undefined)
  const navigation = routeState.success ? routeState.data : undefined
  const [routeAttempt, setRouteAttempt] = useState(0)
  const [previewResult, setPreviewResult] = useState<{ destination: Coordinates; route?: RoutePreview; revision?: string; error?: string; lastKnown: boolean }>()
  const [draft, setDraft] = useState<{ destination: Destination; routes?: RoutePreview[]; revision?: string; origin?: Coordinates; selected: number }>()
  const previewing = !!draft
  const [pending, setPending] = useState<{ destination?: Coordinates; until: number }>()
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [searched, setSearched] = useState(false)
  const session = useRef(crypto.randomUUID())
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const status = useRef<HTMLDivElement>(null)
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const drawerSizes = () => {
    const element = root.current!
    const area = element.getBoundingClientRect()
    const viewport = window.visualViewport
    const top = viewport?.offsetTop ?? 0
    const height = viewport?.height ?? window.innerHeight
    const header = Number.parseFloat(getComputedStyle(element).getPropertyValue('--device-header-height')) || 0
    const maximum = Math.max(140, top + height - Math.max(top, area.top + header) - 24)
    const portraitTablet = !!element.closest('.workspace-tablet:not(.workspace-landscape)')
    const open = controlsContainer ? Math.max(140, Math.min(height * 0.55, top + height - controlsContainer.getBoundingClientRect().top - 250)) : Math.min(height * (portraitTablet ? 0.65 : 0.8), portraitTablet ? 640 : Infinity, maximum)
    return { closed: collapsedHeight.current, recent: Math.min(collapsedHeight.current + 34 + 3 * 68, open), open }
  }
  const [insets, setInsets] = useState({ top: 150, right: 24, bottom: 240, left: 24 })
  const [cardHeight, setCardHeight] = useState(200)
  const retrieval = useRef<AbortController | undefined>(undefined)
  const lastPosition = useRef<{ device: string; position?: Coordinates }>(undefined)
  if (lastPosition.current?.device !== device) lastPosition.current = { device, position: readNavigationPosition(device) }
  const previewPosition = position ?? navigation?.origin ?? (!started ? lastPosition.current.position : undefined)
  const positionRef = useRef(previewPosition)
  positionRef.current = previewPosition
  // biome-ignore lint/correctness/useExhaustiveDependencies: save changed coordinates, not repeated GPS snapshots or heading changes
  useEffect(() => {
    if (!position) return
    lastPosition.current = { device, position }
    saveNavigationPosition(device, position)
  }, [device, position?.latitude, position?.longitude])
  // Keep the accepted preview until the device publishes its route. Tie each
  // geometry to its destination so another app's destination cannot reuse it.
  const activeDestination = fresh ? (pending && now < pending.until ? pending.destination : current) : undefined
  const mapDestination = draft?.destination ?? activeDestination
  const searchOpen = drawerExpanded && !mapDestination
  const instruction = !draft && sameDestination(current, activeDestination) && navigation?.status === 'ready' ? deviceInstruction : undefined
  const preview = sameDestination(previewResult?.destination, activeDestination) && previewResult?.revision === navigation?.revision && navigation?.status === 'ready' ? previewResult : undefined
  const mapRoute = draft ? draft.routes?.[draft.selected]?.geometry.coordinates : preview?.route?.geometry.coordinates
  useEffect(() => {
    if (!controlsActive) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [controlsActive])
  // biome-ignore lint/correctness/useExhaustiveDependencies: destination previews belong to the selected device
  useEffect(() => {
    setDraft(undefined)
    setBusy(false)
    setError('')
    setPending(undefined)
    setPreviewResult(undefined)
    return () => retrieval.current?.abort()
  }, [device])
  useEffect(() => {
    if (pending && (now >= pending.until || (fresh && (sameDestination(current, pending.destination) || (!current && !pending.destination))))) setPending(undefined)
  }, [pending, current, fresh, now])
  // biome-ignore lint/correctness/useExhaustiveDependencies: capture the closed panel height only when search opens
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !drawerExpanded || !controlsActive) return
    const viewport = window.visualViewport
    const measure = () => {
      const area = element.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const keyboard = Math.max(0, area.bottom - bottom)
      const available = Math.min(drawerHeight ?? drawerSizes()[drawerStop], drawerSizes().open)
      element.style.setProperty('--navigation-keyboard-inset', `${keyboard}px`)
      element.style.setProperty('--navigation-search-height', `${available}px`)
      status.current?.style.setProperty('--navigation-search-height', `${available}px`)
    }
    measure()
    let animation: Animation | undefined
    if (!controlsContainer && drawerHeight === undefined && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const height = element.style.getPropertyValue('--navigation-search-height')
      animation = status.current?.animate([{ height: `${cardHeight}px` }, { height }], { duration: 180, easing: 'ease-out' })
    }
    if (focusSearch.current) {
      input.current?.focus({ preventScroll: true })
      focusSearch.current = false
    }
    viewport?.addEventListener('resize', measure)
    viewport?.addEventListener('scroll', measure)
    window.addEventListener('resize', measure)
    return () => {
      animation?.cancel()
      viewport?.removeEventListener('resize', measure)
      viewport?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      element.style.removeProperty('--navigation-keyboard-inset')
      element.style.removeProperty('--navigation-search-height')
      status.current?.style.removeProperty('--navigation-search-height')
    }
  }, [drawerExpanded, controlsActive, controlsContainer, drawerHeight, drawerStop])
  useEffect(() => {
    if (!controlsActive) setDrawerExpanded(false)
  }, [controlsActive])
  useEffect(() => {
    if (!drawerExpanded || busy || draft) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && status.current?.contains(event.target)) return
      input.current?.blur()
      setDrawerExpanded(false)
      setDrawerHeight(undefined)
      setQuery('')
      setError('')
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [drawerExpanded, busy, draft])
  // biome-ignore lint/correctness/useExhaustiveDependencies: recentAttempt explicitly retries a failed device read
  useEffect(() => {
    if (!controlsActive || !searchOpen || !home.connected) return
    let cancelled = false
    setRecent({ device })
    void recentDestinations(client, device)
      .then((places) => {
        if (!cancelled) setRecent({ device, places })
      })
      .catch(() => {
        if (!cancelled) setRecent({ device, error: 'Cannot load recent destinations from the device.' })
      })
    return () => {
      cancelled = true
    }
  }, [client, device, controlsActive, searchOpen, home.connected, recentAttempt])
  useEffect(() => {
    setResults([])
    setSearched(false)
    if (!controlsActive || !searchOpen || query.trim().length < 3) {
      setSearching(false)
      return
    }
    const abort = new AbortController()
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const items = await searchDestinations(client, query.trim(), session.current, positionRef.current, abort.signal, device)
        if (!abort.signal.aborted) {
          setResults(items)
          setSearched(true)
          setError('')
        }
      } catch (cause) {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Search failed.')
      } finally {
        if (!abort.signal.aborted) setSearching(false)
      }
    }, 400)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [client, query, controlsActive, searchOpen, device])
  // A revision binds geometry, directions, speed limits and estimates to one device route.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart transfers only when revision or destination identity changes
  useEffect(() => {
    if (!controlsActive || !fresh || !current || !navigation?.revision || !sameDestination(current, navigation.destination)) return
    const revision = navigation.revision
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const route = await readDeviceRoute(client, device, revision, abort.signal)
        if (!abort.signal.aborted) setPreviewResult({ destination: current, revision, route, lastKnown: navigation.lastKnown ?? false })
      } catch (cause) {
        if (abort.signal.aborted) return
        setPreviewResult({ destination: current, revision, lastKnown: false, error: cause instanceof Error ? cause.message : 'Cannot load device route.' })
        timer = setTimeout(load, 2000)
      }
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [controlsActive, fresh, client, device, navigation?.revision, current?.latitude, current?.longitude, routeAttempt])
  const choose = async (selection: Suggestion | Destination) => {
    retrieval.current?.abort()
    const abort = new AbortController()
    retrieval.current = abort
    setBusy(true)
    setError('')
    try {
      const place = 'mapbox_id' in selection ? await retrieveDestination(client, selection, session.current, abort.signal, device) : selection
      if (abort.signal.aborted) return
      session.current = crypto.randomUUID()
      input.current?.blur()
      setDrawerExpanded(false)
      setDrawerHeight(undefined)
      setDraft({ destination: place, selected: 0 })
      setQuery('')
      setResults([])
      setSearched(false)
      onNavigate()
      const options = await readDevicePreview(client, device, place, abort.signal)
      if (!abort.signal.aborted) setDraft({ destination: place, selected: 0, ...options })
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Cannot load routes.')
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  const cancelPreview = () => {
    retrieval.current?.abort()
    setDraft(undefined)
    setBusy(false)
    setError('')
  }
  const start = async () => {
    if (!draft?.routes || busy) return
    const abort = new AbortController()
    retrieval.current?.abort()
    retrieval.current = abort
    setBusy(true)
    setError('')
    try {
      await sendDestination(client, device, draft.destination, draft.revision ? { previewRevision: draft.revision, routeIndex: draft.selected } : undefined)
      if (abort.signal.aborted) return
      const route = draft.routes[draft.selected]
      setPreviewResult({ destination: draft.destination, route, lastKnown: !position })
      setPending({ destination: draft.destination, until: Date.now() + 5000 })
      setDraft(undefined)
      setDrawerExpanded(false)
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Cannot start navigation.')
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  const stop = async () => {
    setBusy(true)
    setError('')
    try {
      await stopNavigation(client, device)
      retrieval.current?.abort()
      setPending({ until: Date.now() + 5000 })
      setPreviewResult(undefined)
      setDrawerExpanded(false)
      setDrawerHeight(undefined)
      setQuery('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Cannot stop navigation.')
    } finally {
      setBusy(false)
    }
  }
  useLayoutEffect(() => {
    if (!controlsActive || !root.current || !panel.current || !status.current) return
    const measure = () => {
      if (!status.current!.offsetHeight) return
      // Alerts overlay the map above the card. Only the stable device content
      // reserves map space, so appearing warnings never recenter the map.
      const card = status.current!.getBoundingClientRect()
      // Read the committed DOM state. A queued resize from the previous render
      // must never save an expanded or dragged height as the closed height.
      if (!root.current!.classList.contains('navigation-expanded') && !drawerDrag.current) collapsedHeight.current = card.height
      const headerHeight = Number.parseFloat(getComputedStyle(root.current!).getPropertyValue('--device-header-height')) || 0
      const sidebar = !!controlsContainer
      const previewSide = previewing && getComputedStyle(root.current!).getPropertyValue('--route-preview-side').trim() === '1'
      // Reserve the closed controls only. Expanding the drawer overlays the map
      // without fitting, rotating, or moving its camera.
      const next = sidebar
        ? { top: 96, right: 24, bottom: 104, left: 24 }
        : previewSide
          ? { top: headerHeight + 16, right: 24, bottom: 92, left: 24 }
          : { top: headerHeight + 96, right: 24, bottom: collapsedHeight.current + 24 + (previewing ? 88 : 0), left: 24 }
      setCardHeight(card.height)
      setInsets((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root.current)
    observer.observe(panel.current)
    observer.observe(status.current)
    measure()
    return () => observer.disconnect()
  }, [controlsActive, controlsContainer, previewing])
  const clearSelection = () => {
    retrieval.current?.abort()
    setBusy(false)
    setQuery('')
    setError('')
  }
  const closeSearch = () => {
    if (busy) return
    clearSelection()
    input.current?.blur()
    setDrawerExpanded(false)
    setDrawerHeight(undefined)
    requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }))
  }
  const advanceDrawer = () => {
    if (drawerExpanded && drawerStop === 'open') closeSearch()
    else {
      setDrawerStop(drawerExpanded ? 'open' : 'recent')
      setDrawerHeight(undefined)
      setDrawerExpanded(true)
    }
  }
  const retryRoute = () => {
    const destination = Destination.safeParse(home.liveState?.params?.NavDestination)
    if (navigation?.status === 'error' && destination.success) void choose(destination.data)
    else setRouteAttempt((value) => value + 1)
  }
  const selectedPreview = draft?.routes?.[draft.selected]
  const trip = instruction ? { duration: instruction.timeRemaining, distance: instruction.distanceRemaining } : preview?.route
  const directions = routeDirections(preview?.route, instruction)
  const navigationPanel = (
    <div ref={panel} className="navigation-panel">
      <div className="navigation-details">
        {error && (!drawerExpanded || mapDestination) ? (
          <p className="navigation-error" role="alert">
            {error}
          </p>
        ) : null}
        {draft ? (
          <div className="navigation-route-preview" aria-label="Route preview">
            <div className="navigation-preview-heading">
              <div>
                <strong>{draft.destination.name}</strong>
                <small>{draft.destination.address}</small>
              </div>
              <Button aria-label="Cancel route preview" disabled={busy && !!draft.routes} onClick={cancelPreview}>
                <X size={20} />
              </Button>
            </div>
            {!draft.routes && busy ? (
              <p className="navigation-preview-loading" role="status">
                <LoaderCircle size={18} className="animate-spin" />
                Finding routes...
              </p>
            ) : null}
            {!position && draft.routes ? <small className="navigation-note">From last device location</small> : null}
            <div className="navigation-preview-actions">
              {selectedPreview ? (
                <div className="navigation-preview-summary" aria-live="polite">
                  <strong>
                    {distanceLabel(selectedPreview.distance, metric)} · {formatTime(new Date(now + selectedPreview.duration * 1000))}
                  </strong>
                  {selectedPreview.legs?.[0]?.summary ? <small>{selectedPreview.legs[0].summary}</small> : null}
                </div>
              ) : null}
              {error ? (
                <Button disabled={busy} onClick={() => void choose(draft.destination)}>
                  Refresh routes
                </Button>
              ) : null}
              <Button className="navigation-go" disabled={busy || !draft.routes || !home.connected} onClick={() => void start()}>
                {busy && draft.routes ? 'Starting...' : 'Go'}
                <ArrowRight size={20} />
              </Button>
            </div>
          </div>
        ) : mapDestination ? (
          <div className="navigation-active">
            <div className="navigation-trip-summary">
              <div className="navigation-trip-copy">
                {trip ? (
                  <div title={!instruction ? (!position ? 'Preview from last device location' : 'Route preview') : undefined}>
                    <strong className="navigation-trip-duration">{durationLabel(trip.duration)}</strong>
                    <div className="navigation-trip-meta">
                      <span>{distanceLabel(trip.distance, metric)}</span>
                      <span aria-hidden="true">·</span>
                      <time>{formatTime(new Date(now + trip.duration * 1000))}</time>
                    </div>
                  </div>
                ) : preview?.error || navigation?.error ? (
                  <p className="navigation-error" role="alert">
                    {preview?.error || navigation?.error}
                    <Button disabled={busy} onClick={retryRoute}>
                      Retry
                    </Button>
                  </p>
                ) : (
                  <span>{navigation?.status === 'waitingForGps' ? 'Waiting for device GPS' : 'Loading device route...'}</span>
                )}
              </div>
              <div className="navigation-trip-actions">
                <Button
                  className="navigation-directions-toggle"
                  aria-label={drawerExpanded ? 'Hide directions' : 'Show directions'}
                  aria-expanded={drawerExpanded}
                  onClick={() => {
                    setDrawerStop('open')
                    setDrawerHeight(undefined)
                    setDrawerExpanded(!drawerExpanded)
                  }}
                >
                  {drawerExpanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </Button>
                <Button className="navigation-end" aria-label="End route" title="End route" disabled={busy || !fresh} onClick={() => void stop()}>
                  <X size={20} />
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
      {!draft && mapDestination && drawerExpanded && directions.length ? (
        <ol className="navigation-directions" aria-label="Route directions">
          {directions.map((direction, index) => (
            <li key={`${index}-${direction.maneuverPrimaryText}`} aria-current={instruction && index === 0 ? 'step' : undefined}>
              <TurnIcon instruction={direction} />
              <span>{direction.maneuverPrimaryText}</span>
              {direction.maneuverDistance > 0 ? <strong>{distanceLabel(direction.maneuverDistance, metric)}</strong> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {!mapDestination ? (
        <>
          {drawerExpanded ? (
            <div className="navigation-search navigation-search-inline">
              <Search size={20} />
              <input
                ref={input}
                aria-label="Search destinations"
                placeholder="Where to?"
                value={query}
                disabled={busy}
                autoComplete="off"
                enterKeyHint="search"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') closeSearch()
                }}
              />
              {searching || busy ? <LoaderCircle size={20} className="animate-spin" /> : null}
            </div>
          ) : (
            <button
              type="button"
              ref={searchTrigger}
              className="navigation-search navigation-search-trigger"
              aria-label="Search destinations"
              onClick={() => {
                focusSearch.current = true
                setDrawerStop('open')
                setDrawerHeight(undefined)
                setDrawerExpanded(true)
              }}
            >
              <Search size={21} />
              <span>Where to?</span>
            </button>
          )}
          {drawerExpanded ? (
            <div className="navigation-search-content">
              {error ? (
                <p className="navigation-error" role="alert">
                  {error}
                </p>
              ) : null}
              {!query.trim() ? (
                !home.connected ? (
                  <p className="navigation-empty" role="status">
                    Connect to the device to load recent destinations.
                  </p>
                ) : recent?.device !== device || (!recent.places && !recent.error) ? (
                  <p className="navigation-empty" role="status">
                    Loading recent destinations...
                  </p>
                ) : recent.error ? (
                  <div className="navigation-empty" role="status">
                    <span>{recent.error}</span>
                    <Button onClick={() => setRecentAttempt((attempt) => attempt + 1)}>Retry</Button>
                  </div>
                ) : recent.places?.length ? (
                  <>
                    <h3 className="navigation-recents-title">Recent destinations</h3>
                    <div className="navigation-results" aria-label="Recent destinations">
                      {recent.places.map((place) => (
                        <Button key={`${place.latitude},${place.longitude}`} disabled={busy || !fresh} onClick={() => void choose(place)}>
                          <History size={21} />
                          <span>
                            <strong>{place.name}</strong>
                            <small>{place.address}</small>
                          </span>
                          <ArrowRight size={18} />
                        </Button>
                      ))}
                    </div>
                  </>
                ) : null
              ) : results.length ? (
                <div className="navigation-results" aria-label="Search results">
                  {results.map((result) => (
                    <Button key={result.mapbox_id} disabled={busy || !fresh} onClick={() => void choose(result)}>
                      <MapPin size={21} />
                      <span>
                        <strong>{result.name}</strong>
                        <small>{result.full_address || result.place_formatted}</small>
                      </span>
                      <ArrowRight size={18} />
                    </Button>
                  ))}
                </div>
              ) : searching || searched ? (
                <p className="navigation-empty" role="status">
                  {searching ? 'Searching...' : 'No places found. Try another name or address.'}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
  const controls = (
    <div ref={status} className={`navigation-device-card ${drawerExpanded ? 'navigation-expanded' : ''} ${previewing ? 'navigation-previewing' : ''}`}>
      {
        <button
          type="button"
          className="navigation-drawer-handle"
          aria-label={drawerExpanded ? 'Collapse navigation panel' : 'Expand navigation panel'}
          aria-expanded={drawerExpanded}
          disabled={busy || !!draft}
          onClick={(event) => {
            if (event.detail !== 0) return
            advanceDrawer()
          }}
          onPointerDown={(event) => {
            if (busy || draft || event.button !== 0) return
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            const height = status.current!.getBoundingClientRect().height
            drawerDrag.current = { y: event.clientY, height, current: height, moved: false }
            input.current?.blur()
          }}
          onPointerMove={(event) => {
            const drag = drawerDrag.current
            if (!drag) return
            const offset = drag.y - event.clientY
            if (Math.abs(offset) < 6 && !drag.moved) return
            drag.moved = true
            const maximum = Math.max(collapsedHeight.current, drawerSizes().open)
            drag.current = Math.min(maximum, Math.max(collapsedHeight.current, drag.height + offset))
            setDrawerHeight(drag.current)
            setDrawerExpanded(true)
          }}
          onPointerUp={(event) => {
            const drag = drawerDrag.current
            drawerDrag.current = undefined
            event.currentTarget.releasePointerCapture(event.pointerId)
            if (!drag) return
            if (!drag.moved) {
              advanceDrawer()
              return
            }
            const sizes = drawerSizes()
            const nearest = (['closed', 'recent', 'open'] as const).reduce((best, next) => (Math.abs(sizes[next] - drag.current) < Math.abs(sizes[best] - drag.current) ? next : best))
            if (nearest === 'closed') closeSearch()
            else {
              setDrawerStop(nearest)
              setDrawerHeight(undefined)
              setDrawerExpanded(true)
            }
          }}
          onPointerCancel={() => {
            drawerDrag.current = undefined
            setDrawerHeight(undefined)
          }}
        >
          <span />
        </button>
      }
      {children(navigationPanel)}
    </div>
  )
  return (
    <>
      <section
        ref={root}
        className={`device-visual navigation-page navigation-home ${liveView ? 'navigation-live' : ''} ${instruction ? 'navigation-guided' : ''} ${drawerExpanded ? 'navigation-expanded' : ''} ${previewing ? 'navigation-previewing' : ''}`}
        aria-label="Device overview"
        hidden={!active}
        style={{ '--navigation-card-height': `${cardHeight}px`, '--navigation-closed-height': `${collapsedHeight.current}px` } as CSSProperties}
      >
        <div className="navigation-map-pane">
          <Suspense
            fallback={
              <div className="navigation-map-loading">
                <LoaderCircle className="animate-spin" />
              </div>
            }
          >
            <NavigationMap
              client={client}
              position={position}
              lastKnownPosition={draft?.origin ?? lastPosition.current.position ?? navigation?.origin ?? undefined}
              destination={mapDestination}
              route={mapRoute}
              alternatives={draft?.routes}
              selectedRoute={draft?.selected}
              selectionDisabled={busy}
              onSelectRoute={(selected) => {
                if (!busy) setDraft((value) => (value ? { ...value, selected } : value))
              }}
              navigating={!draft && !!mapDestination && started}
              insets={insets}
            />
          </Suspense>
        </div>
        {liveView}

        <HomeDrivingHud home={home} active={active} speedLimit={roadSpeedLimit(position, preview?.route, metric)} />
        <div className="navigation-top-overlay">
          {instruction ? (
            <div className="navigation-next-turn">
              <NavigationGuidance home={{ ...home, now }} />
            </div>
          ) : null}
          <DeviceHomeAlerts info={{ ...home, now }} onControls={onControls} />
        </div>
        {controlsContainer ? null : controls}
      </section>
      {controlsContainer ? createPortal(controls, controlsContainer) : null}
    </>
  )
}
