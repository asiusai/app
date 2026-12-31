import { ArrowRight, ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, CornerUpRight, Flag, History, LoaderCircle, LocateOff, MapPin, RotateCcw, RotateCw, Search, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AppClient } from './app-client.ts'
import { drivingNotices, type DeviceHomeInfo } from './device-home.tsx'
import { CameraPill, DriverToggle, DrivingAlert, SpeedReadout, drivingBorder } from './driving-hud.tsx'
import { getHomeVehicleStatus } from './device-status.ts'
import { gpsConnection } from './gps-status.ts'
import { InCarState } from './in-car-stream.ts'
import type { CameraName } from './webrtc.ts'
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
  networkLocation,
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
import { LiveCameraSwipe, LiveOverlay } from './live-overlay.tsx'

const NavigationMap = lazy(() => import('./navigation-map.tsx'))
const isEnabled = (value: unknown) => value === true || value === 1 || value === '1'
const sameDestination = (a: Coordinates | undefined, b: Coordinates | undefined) => !!a && !!b && a.latitude === b.latitude && a.longitude === b.longitude
export function navigationState(home: Pick<DeviceHomeInfo, 'connected' | 'liveState'>, now = Date.now()) {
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
export function NavigationGuidance({ home, next }: { home: DeviceHomeInfo; next?: RouteDirection }) {
  const { destination, instruction, metric } = navigationState(home)
  // The distance at which this step first appeared fills the progress bar.
  const step = useRef<{ text: string; start: number }>(undefined)
  if (!destination || !instruction) return null
  if (step.current?.text !== instruction.maneuverPrimaryText || instruction.maneuverDistance > step.current.start) step.current = { text: instruction.maneuverPrimaryText, start: Math.max(instruction.maneuverDistance, 1) }
  const progress = Math.min(1, Math.max(0, 1 - instruction.maneuverDistance / step.current.start))
  const soon = instruction.maneuverDistance < 120 && instruction.maneuverType !== 'arrive'
  return (
    <div className="navigation-guidance-wrap">
      <div className={`navigation-guidance ${soon ? 'is-soon' : ''}`} aria-label="Next turn" title={[instruction.maneuverPrimaryText, instruction.maneuverSecondaryText].filter(Boolean).join(' - ')}>
        <span className="navigation-turn">
          <TurnIcon instruction={instruction} />
        </span>
        <span className="navigation-guidance-copy">
          <strong>{distanceLabel(instruction.maneuverDistance, metric)}</strong>
          <span>{instruction.maneuverPrimaryText}</span>
        </span>
        <i className="navigation-guidance-progress" style={{ transform: `scaleX(${progress})` }} />
      </div>
      {next ? (
        <div className="navigation-guidance-next" title={next.maneuverPrimaryText} aria-label={`Then ${next.maneuverPrimaryText}`}>
          Then <TurnIcon instruction={next} />
        </div>
      ) : null}
    </div>
  )
}

const CAMERAS = ['road', 'wideRoad', 'driver'] as const
const CAMERA_NAMES: Record<CameraName, string> = { road: 'Road', wideRoad: 'Wide', driver: 'Driver' }

type HudProps = { home: DeviceHomeInfo; now: number; speedLimit?: number; camera: boolean; liveCamera: CameraName; onCycleCamera: () => void; onDriverCamera: () => void }

/** The HUD status label, or undefined while the device is onroad (the HUD then shows the speed). */
export function homeStateLabel(home: DeviceHomeInfo, now: number) {
  const fresh = home.connected && !!home.liveState?.receivedAt && now - home.liveState.receivedAt < 5000
  if (fresh && home.liveState?.services?.deviceState?.started === true) return undefined
  if (!home.connected) return 'Offline'
  if (!fresh) return 'Connecting'
  // Installed stack that has not connected yet: the first start downloads and builds it.
  return home.stack && !home.stack.name ? 'Starting' : 'Parked'
}

// Speed, road speed limit, and driver monitoring over the map or the camera.
function HomeHud({ home, now, speedLimit, camera, liveCamera, onCycleCamera, onDriverCamera }: HudProps) {
  const driverCamera = liveCamera === 'driver'
  const vehicle = getHomeVehicleStatus({ ...home, now })
  const state = homeStateLabel(home, now)
  const started = state === undefined
  const monitoring = InCarState.shape.services.shape.driverMonitoringState.safeParse(home.liveState?.services?.driverMonitoringState)
  const vision = started && monitoring.success && monitoring.data?.activePolicy === 'vision' ? monitoring.data : undefined
  return (
    <div className="home-hud" aria-label="Driving status">
      {!started ? <strong className="home-state">{state}</strong> : vehicle?.speed !== undefined ? <SpeedReadout speed={vehicle.speed} unit={vehicle.unit} limit={speedLimit} /> : null}
      {camera ? <CameraPill cameras={CAMERAS.map((value) => CAMERA_NAMES[value])} current={CAMERAS.indexOf(liveCamera)} onCycle={onCycleCamera} /> : null}
      {vision ? <DriverToggle state={vision} active={camera && driverCamera} label={camera && driverCamera ? 'Show road camera' : 'Show driver camera'} onClick={onDriverCamera} /> : null}
    </div>
  )
}

type Props = {
  client: AppClient
  device: string
  home: DeviceHomeInfo
  active: boolean
  /** Shows the live camera instead of the map in the top view. */
  camera: boolean
  /** Show the destination search field and routes on Home. */
  search: boolean
  /** The running program provides the navigation RPC methods right now. */
  searchReady?: boolean
  liveCamera: CameraName
  onSwipeView?: (view: 'map' | 'camera') => void
  onSwipeCamera: (step: 1 | -1) => void
  onCycleCamera: () => void
  onDriverCamera: () => void
  onNavigate: () => void
  sidebar?: HTMLElement | null
  viewSwitch?: ReactNode
  liveView?: ReactNode
  /** Device content below the search. */
  children: ReactNode
}
function HomeSheet({ sidebar, children }: { sidebar?: HTMLElement | null; children: ReactNode }) {
  const sheet = <div className="home-sheet">{children}</div>
  return sidebar ? createPortal(sheet, sidebar) : sheet
}

export default function NavigationHome({ client, device, home, active, camera, search, searchReady = search, liveCamera, onSwipeView, onSwipeCamera, onCycleCamera, onDriverCamera, onNavigate, sidebar, viewSwitch, liveView, children }: Props) {
  const [now, setNow] = useState(Date.now)
  const swipeTarget = useRef(onSwipeCamera)
  swipeTarget.current = onSwipeCamera
  const swipeCamera = useCallback((step: 1 | -1) => swipeTarget.current(step), [])
  // Parse the live state once per heartbeat or clock tick, not on every render.
  const { connected, liveState } = home
  const { position, destination: current, instruction: deviceInstruction, metric, fresh, started } = useMemo(() => navigationState({ connected, liveState }, now), [connected, liveState, now])
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Suggestion[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [recent, setRecent] = useState<{ device: string; places?: Destination[]; error?: string }>()
  const [recentAttempt, setRecentAttempt] = useState(0)
  const liveNavigation = fresh ? liveState?.navigation : undefined
  const navigation = useMemo(() => {
    const routeState = NavigationRouteState.safeParse(liveNavigation)
    return routeState.success ? routeState.data : undefined
  }, [liveNavigation])
  const [routeAttempt, setRouteAttempt] = useState(0)
  const [previewResult, setPreviewResult] = useState<{ destination: Coordinates; route?: RoutePreview; revision?: string; error?: string; lastKnown: boolean }>()
  const [routeChoices, setRouteChoices] = useState<{ destination: Destination; routes: RoutePreview[]; revision?: string; origin?: Coordinates; selected: number }>()
  const [pending, setPending] = useState<{ destination?: Destination; until: number }>()
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [searched, setSearched] = useState(false)
  const session = useRef(crypto.randomUUID())
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const mapPaneRef = useRef<HTMLDivElement>(null)
  const previousView = useRef(camera)
  const gesture = useRef<{ id: number; x: number; y: number; time: number; onMap: boolean; moved: boolean }>(undefined)
  const swallowClick = useRef(false)
  useEffect(() => {
    const previous = previousView.current
    previousView.current = camera
    if (previous === camera || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const target = camera ? stageRef.current?.querySelector<HTMLElement>('.device-camera-pane') : mapPaneRef.current
    const offset = camera ? 28 : -28
    const motion = target?.animate(
      [
        { transform: `translateX(${offset}px)`, opacity: 0.6 },
        { transform: 'translateX(0)', opacity: 1 },
      ],
      { duration: 220, easing: 'ease-out' },
    )
    return () => motion?.cancel()
  }, [camera])
  const searchArea = useRef<HTMLDivElement>(null)
  const retrieval = useRef<AbortController | undefined>(undefined)
  const lastPosition = useRef<{ device: string; position?: Coordinates }>(undefined)
  if (lastPosition.current?.device !== device) lastPosition.current = { device, position: readNavigationPosition(device) }
  const reportedPosition = position ?? routeChoices?.origin ?? navigation?.origin
  const previewPosition = reportedPosition ?? (!started ? lastPosition.current.position : undefined)
  const positionRef = useRef(previewPosition)
  positionRef.current = previewPosition
  // biome-ignore lint/correctness/useExhaustiveDependencies: save changed coordinates, not repeated GPS snapshots or heading changes
  useEffect(() => {
    if (!reportedPosition) return
    lastPosition.current = { device, position: reportedPosition }
    saveNavigationPosition(device, reportedPosition)
  }, [device, reportedPosition?.latitude, reportedPosition?.longitude])
  // Keep the accepted route until the device publishes its route. Tie each
  // geometry to its destination so another app's destination cannot reuse it.
  const activeDestination = fresh ? (pending && now < pending.until ? pending.destination : current) : undefined
  const activeChoices = routeChoices && sameDestination(routeChoices.destination, activeDestination) ? routeChoices : undefined
  const mapDestination = activeDestination
  const showDestinations = !mapDestination
  const instruction = sameDestination(current, activeDestination) && navigation?.status === 'ready' ? deviceInstruction : undefined
  const preview = sameDestination(previewResult?.destination, activeDestination) && previewResult?.revision === navigation?.revision && navigation?.status === 'ready' ? previewResult : undefined
  const selectedChoice = activeChoices?.routes[activeChoices.selected]
  const mapRoute = preview?.route?.geometry.coordinates ?? selectedChoice?.geometry.coordinates
  const mapAlternatives = activeChoices && activeChoices.routes.length > 1 ? activeChoices.routes : undefined
  const [approximate, setApproximate] = useState<Coordinates>()
  const lastKnownPosition = activeChoices?.origin ?? navigation?.origin ?? lastPosition.current.position
  const needsNetworkLocation = active && !position && !lastKnownPosition && !mapDestination
  useEffect(() => {
    if (!needsNetworkLocation) return
    let cancelled = false
    const refresh = () => {
      void networkLocation().then((value) => {
        if (!cancelled && value) setApproximate(value)
      })
    }
    refresh()
    window.addEventListener('online', refresh)
    const timer = window.setInterval(refresh, 10 * 60_000)
    return () => {
      cancelled = true
      window.removeEventListener('online', refresh)
      window.clearInterval(timer)
    }
  }, [needsNetworkLocation])
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  // biome-ignore lint/correctness/useExhaustiveDependencies: destination routes belong to the selected device
  useEffect(() => {
    setRouteChoices(undefined)
    setBusy(false)
    setError('')
    setPending(undefined)
    setPreviewResult(undefined)
    return () => retrieval.current?.abort()
  }, [device])
  useEffect(() => {
    if (pending && (now >= pending.until || (fresh && (sameDestination(current, pending.destination) || (!current && !pending.destination))))) setPending(undefined)
  }, [pending, current, fresh, now])
  useEffect(() => {
    if (!active) setSearchOpen(false)
  }, [active])
  useEffect(() => {
    if (!searchOpen || busy) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && (searchArea.current?.contains(event.target) || event.target.closest('.home-top'))) return
      input.current?.blur()
      setSearchOpen(false)
      setQuery('')
      setError('')
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [searchOpen, busy])
  // biome-ignore lint/correctness/useExhaustiveDependencies: recentAttempt explicitly retries a failed device read
  useEffect(() => {
    if (!active || !searchReady || !showDestinations || !home.connected) return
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
  }, [client, device, active, searchReady, showDestinations, home.connected, recentAttempt])
  useEffect(() => {
    setResults([])
    setSearched(false)
    if (!active || !searchOpen || !searchReady || !home.connected || query.trim().length < 3) {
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
  }, [client, query, active, searchOpen, searchReady, home.connected, device])
  // A revision binds geometry, directions, speed limits and estimates to one device route.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart transfers only when revision or destination identity changes
  useEffect(() => {
    if (!active || !fresh || !current || !navigation?.revision || !sameDestination(current, navigation.destination)) return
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
  }, [active, fresh, client, device, navigation?.revision, current?.latitude, current?.longitude, routeAttempt])
  const closeSearch = useCallback(() => {
    if (busy) return
    retrieval.current?.abort()
    input.current?.blur()
    setQuery('')
    setError('')
    setSearchOpen(false)
  }, [busy])
  useEffect(() => {
    if (!searchOpen) return
    const onBack = (event: Event) => {
      event.preventDefault()
      closeSearch()
      root.current?.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    }
    window.addEventListener('asius:back', onBack, true)
    return () => window.removeEventListener('asius:back', onBack, true)
  }, [searchOpen, closeSearch])
  const openSearch = () => {
    onNavigate()
    setSearchOpen(true)
    if (sidebar) return
    // Slide the sheet over the top view so results have room above the keyboard.
    requestAnimationFrame(() =>
      root.current?.scrollTo({ top: Math.max(0, (root.current?.querySelector('.home-top')?.clientHeight ?? 0) - 72), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }),
    )
  }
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
      setSearchOpen(false)
      setQuery('')
      setResults([])
      setSearched(false)
      setRouteChoices(undefined)
      setPreviewResult(undefined)
      setPending({ destination: place, until: Date.now() + 10_000 })
      root.current?.scrollTo({ top: 0, behavior: 'smooth' })
      onNavigate()
      const options = await readDevicePreview(client, device, place, abort.signal)
      if (abort.signal.aborted) return
      setRouteChoices({ destination: place, routes: options.routes, revision: options.revision, origin: options.origin, selected: 0 })
      setPreviewResult({ destination: place, route: options.routes[0], revision: options.revision, lastKnown: !position })
      await sendDestination(client, device, place, options.revision ? { previewRevision: options.revision, routeIndex: 0 } : undefined)
      if (abort.signal.aborted) return
      setPending({ destination: place, until: Date.now() + 5000 })
    } catch (cause) {
      if (!abort.signal.aborted) {
        setPending(undefined)
        setRouteChoices(undefined)
        setError(cause instanceof Error ? cause.message : 'Cannot start navigation.')
      }
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  const selectRoute = async (selected: number) => {
    if (!activeChoices || busy || selected === activeChoices.selected || !activeChoices.routes[selected]) return
    const abort = new AbortController()
    retrieval.current?.abort()
    retrieval.current = abort
    const previous = activeChoices.selected
    setBusy(true)
    setError('')
    setRouteChoices((value) => (value ? { ...value, selected } : value))
    setPreviewResult({ destination: activeChoices.destination, route: activeChoices.routes[selected], revision: activeChoices.revision, lastKnown: !position })
    try {
      await sendDestination(client, device, activeChoices.destination, activeChoices.revision ? { previewRevision: activeChoices.revision, routeIndex: selected } : undefined)
      if (!abort.signal.aborted) setPending({ destination: activeChoices.destination, until: Date.now() + 5000 })
    } catch (cause) {
      if (!abort.signal.aborted) {
        setRouteChoices((value) => (value ? { ...value, selected: previous } : value))
        setPreviewResult({ destination: activeChoices.destination, route: activeChoices.routes[previous], revision: activeChoices.revision, lastKnown: !position })
        setError(cause instanceof Error ? cause.message : 'Cannot switch route.')
      }
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  const stop = async () => {
    retrieval.current?.abort()
    setBusy(true)
    setError('')
    setRouteChoices(undefined)
    setPreviewResult(undefined)
    setPending({ until: Date.now() + 5000 })
    try {
      await stopNavigation(client, device)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Cannot stop navigation.')
    } finally {
      setBusy(false)
    }
  }
  const retryRoute = () => {
    const destination = Destination.safeParse(home.liveState?.params?.NavDestination)
    if (navigation?.status === 'error' && destination.success) void choose(destination.data)
    else setRouteAttempt((value) => value + 1)
  }
  const trip = instruction ? { duration: instruction.timeRemaining, distance: instruction.distanceRemaining } : preview?.route ?? selectedChoice
  const navDestination = liveState?.params?.NavDestination
  const liveDestinationName = useMemo(() => Destination.safeParse(navDestination).data?.name, [navDestination])
  const destinationName = pending && now < pending.until ? pending.destination?.name : liveDestinationName
  const alert = useMemo(() => drivingNotices({ ...home, now })[0], [home, now])
  const engaged = started && liveState?.services?.selfdriveState?.enabled === true
  const border = drivingBorder(alert && alert.tone !== 'info' ? (alert.tone === 'error' ? 'error' : 'warning') : engaged ? 'engaged' : undefined)
  const places = recent?.device === device ? recent.places : undefined
  const gps = fresh ? gpsConnection(liveState?.services, liveState?.sampledAt) : undefined
  const showNoGps = search && !camera && fresh && !position && (gps === 'no-fix' || gps === 'disconnected')
  const previewRoute = preview?.route
  const nextDirection = useMemo(() => (instruction ? routeDirections(previewRoute, instruction)[1] : undefined), [previewRoute, instruction])
  const banners = useMemo(
    () => (
      <>
        {instruction ? <NavigationGuidance home={{ ...home, now }} next={nextDirection} /> : null}
        <DrivingAlert notice={alert} />
      </>
    ),
    [instruction, home, now, nextDirection, alert],
  )
  const speedLimit = useMemo(() => roadSpeedLimit(position, previewRoute, metric), [position, previewRoute, metric])
  const hud = useMemo(
    () => <HomeHud home={home} now={now} speedLimit={speedLimit} camera={camera} liveCamera={liveCamera} onCycleCamera={onCycleCamera} onDriverCamera={onDriverCamera} />,
    [home, now, speedLimit, camera, liveCamera, onCycleCamera, onDriverCamera],
  )
  // Live fullscreen repeats everything over the video except the Map and Camera switch.
  const overlay = useMemo(
    () => (
      <>
        <div className="home-stage-top">{banners}</div>
        {hud}
      </>
    ),
    [banners, hud],
  )
  const overlayValue = useMemo(() => ({ content: overlay, border }), [overlay, border])
  // The memoized map needs stable inputs. It reads the latest route choice through a ref.
  const selectAction = useRef(selectRoute)
  selectAction.current = selectRoute
  const onSelectRoute = useCallback((selected: number) => void selectAction.current(selected), [])
  const insetTop = instruction ? 132 : 32
  const mapInsets = useMemo(() => ({ top: insetTop, right: 24, bottom: 104, left: 24 }), [insetTop])
  const placeRows = (items: Destination[]) =>
    items.map((place) => (
      <Button key={`${place.latitude},${place.longitude}`} disabled={busy || !fresh} onClick={() => void choose(place)}>
        <History size={20} />
        <span>
          <strong>{place.name}</strong>
          <small>{place.address}</small>
        </span>
        <ArrowRight size={18} />
      </Button>
    ))
  return (
    <section ref={root} className={`device-visual navigation-page navigation-home ${camera ? 'navigation-live' : ''} ${instruction ? 'navigation-guided' : ''}`} aria-label="Device overview" hidden={!active}>
      <div
        className="home-top"
        onPointerDownCapture={(event) => {
          swallowClick.current = false
          if (!event.isPrimary) {
            gesture.current = undefined
            return
          }
          const target = event.target as Element
          if (event.button !== 0 || target.closest('[data-fullscreen="true"]') || (target.closest('button, a, input') && !target.closest('.home-camera-pill'))) return
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), onMap: !!target.closest('.navigation-map-canvas'), moved: false }
        }}
        onPointerMoveCapture={(event) => {
          const start = gesture.current
          if (start?.id !== event.pointerId) return
          const dx = event.clientX - start.x
          const dy = event.clientY - start.y
          if (Math.hypot(dx, dy) > 8) start.moved = true
          if (camera && ((Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.5) || (onSwipeView && dx > 12 && dx > Math.abs(dy) * 1.5))) event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerCancelCapture={() => {
          gesture.current = undefined
        }}
        onPointerUpCapture={(event) => {
          const start = gesture.current
          if (start?.id !== event.pointerId) return
          gesture.current = undefined
          const dx = event.clientX - start.x
          const dy = event.clientY - start.y
          const dt = Math.max(1, performance.now() - start.time)
          if (start.moved || Math.hypot(dx, dy) > 8) {
            swallowClick.current = true
            if (camera) {
              if (Math.abs(dy) >= 48 && Math.abs(dy) > Math.abs(dx) * 1.5) onSwipeCamera(dy < 0 ? 1 : -1)
              else if (onSwipeView && dx >= 48 && dx > Math.abs(dy) * 1.5) onSwipeView('map')
            } else if (onSwipeView && -dx >= 56 && -dx > Math.abs(dy) * 1.75 && (!start.onMap || (dt <= 320 && -dx / dt >= 0.45))) {
              onSwipeView('camera')
            }
          }
        }}
        onClickCapture={(event) => {
          if (swallowClick.current) {
            swallowClick.current = false
            event.stopPropagation()
            return
          }
          if ((event.target as Element).closest('button, a, input, [data-fullscreen="true"]')) return
          if (searchOpen) closeSearch()
          root.current?.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
        }}
      >
        <div ref={stageRef} className={`home-stage ${border}`}>
          <div ref={mapPaneRef} className="navigation-map-pane" aria-hidden={camera}>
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
                lastKnownPosition={lastKnownPosition}
                approximateCenter={approximate}
                destination={mapDestination}
                route={mapRoute}
                alternatives={mapAlternatives}
                selectedRoute={activeChoices?.selected}
                selectionDisabled={busy}
                onSelectRoute={onSelectRoute}
                navigating={!!mapDestination && started}
                insets={mapInsets}
                visible={active && !camera}
              />
            </Suspense>
          </div>
          {camera ? (
            <LiveCameraSwipe.Provider value={swipeCamera}>
              <LiveOverlay.Provider value={overlayValue}>{liveView}</LiveOverlay.Provider>
            </LiveCameraSwipe.Provider>
          ) : null}
          <div className="home-stage-top">
            {showNoGps || viewSwitch ? (
              <div className="home-stage-top-row">
                {showNoGps ? (
                  <span className="home-gps-status" role="status">
                    <LocateOff size={14} aria-hidden="true" />
                    {gps === 'no-fix' ? 'No GPS fix' : 'No GPS'}
                  </span>
                ) : null}
                {viewSwitch}
              </div>
            ) : null}
            {banners}
          </div>
          {hud}
        </div>
      </div>
      <HomeSheet sidebar={sidebar}>
        {error && !searchOpen ? (
          <p className="navigation-error" role="alert">
            {error}
          </p>
        ) : null}
        {mapDestination ? (
          <div className="navigation-active">
            <div className="navigation-trip-summary">
              {trip ? (
                <div className="navigation-trip-facts" title={!instruction ? (!position ? 'Preview from last device location' : 'Route preview') : undefined}>
                  <div>
                    <strong className="navigation-trip-arrival">{formatTime(new Date(now + trip.duration * 1000))}</strong>
                    Arrive
                  </div>
                  <div>
                    <strong>{durationLabel(trip.duration)}</strong>
                    Left
                  </div>
                  <div>
                    <strong>{distanceLabel(trip.distance, metric)}</strong>
                    {destinationName ?? 'Distance'}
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
                <span className="navigation-trip-waiting">
                  {destinationName ? <strong>{destinationName}</strong> : null}
                  {navigation?.status === 'waitingForGps' ? 'Waiting for device GPS' : 'Loading device route...'}
                </span>
              )}
              <div className="navigation-trip-actions">
                <Button className="navigation-end icon-frame" aria-label="End route" title="End route" disabled={!fresh} onClick={() => void stop()}>
                  <X size={20} />
                </Button>
              </div>
            </div>
          </div>
        ) : !search ? null : (
          <div ref={searchArea} className={`navigation-search-area ${searchOpen ? 'is-open' : ''}`}>
            <div className="navigation-search">
              <Search size={22} />
              <input
                ref={input}
                aria-label="Search destinations"
                placeholder="Where to?"
                value={query}
                disabled={busy}
                autoComplete="off"
                enterKeyHint="search"
                onFocus={openSearch}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') closeSearch()
                }}
              />
              {searching || busy ? (
                <LoaderCircle size={20} className="animate-spin" />
              ) : searchOpen ? (
                <Button
                  aria-label="Close search"
                  title="Close search"
                  className="grid size-8 shrink-0 place-items-center rounded-full text-[var(--sheet-muted)]"
                  onClick={() => {
                    closeSearch()
                    root.current?.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
                  }}
                >
                  <X size={18} />
                </Button>
              ) : null}
            </div>
            {!searchOpen ? (
              fresh && places?.length ? (
                <div className="navigation-recent-chips" aria-label="Recent destinations">
                  {places.slice(0, 3).map((place) => (
                    <Button key={`${place.latitude},${place.longitude}`} disabled={busy} onClick={() => void choose(place)}>
                      <History size={13} aria-hidden="true" />
                      {place.name}
                    </Button>
                  ))}
                </div>
              ) : null
            ) : (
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
                  ) : !searchReady ? (
                    <p className="navigation-empty" role="status">
                      Waiting for navigation…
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
                        {placeRows(recent.places)}
                      </div>
                    </>
                  ) : (
                    <p className="navigation-empty" role="status">
                      Search for a place or address.
                    </p>
                  )
                ) : results.length ? (
                  <div className="navigation-results" aria-label="Search results">
                    {results.map((result) => (
                      <Button key={result.mapbox_id} disabled={busy || !fresh} onClick={() => void choose(result)}>
                        <MapPin size={20} />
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
            )}
          </div>
        )}
        {searchOpen ? null : children}
      </HomeSheet>
    </section>
  )
}
