import { useVideoFullscreen } from './use-video-fullscreen.ts'
import type { RouteCabanaSource } from './route-cabana.tsx'
import { cameraKind, cameraNames, cameraOptions, type CameraOption } from './route-cameras.ts'
import { RouteAudio } from './route-audio.tsx'
import { RouteSecondaryVideo } from './route-secondary-video.tsx'
import { RouteExport, type ExportView } from './route-export.tsx'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'
import { RouteTimeline, clipBounds } from './route-timeline.tsx'
import type { RouteClip } from './route-location.ts'
import { Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Settings, LoaderCircle, MapPin, Maximize, Minimize, Pause, Play, Scissors } from 'lucide-react'
import { type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { routeOverlayFrame } from './route-overlay-frame.ts'
import { RouteVideoOverlay, routeDrivingTone } from './route-video-overlay.tsx'
import { drivingBorder } from './driving-hud.tsx'
import { useRouteOverlayLog } from './route-overlay-loader.ts'
import type { RouteFile, RouteSummary } from './storage/schema.ts'
import { RoutePlayback } from './route-playback.ts'
import type { PlaybackDecoder } from './route-decoder.ts'
import { type RouteLog } from './route-log.ts'
import { summaryJourney } from './route-journey.ts'
import { distanceLabel } from './navigation-api.ts'
import { Button } from './ui.tsx'
import './in-car.css'
import { blankPoster } from './blank-poster.ts'

const RouteCabana = lazy(() => import('./route-cabana.tsx'))
const RouteMap = lazy(() => import('./route-map.tsx'))

export const videoTime = (time: number) => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`
export type RouteVideoSelection = { name: string; segment: number; revision: number }
type Props = {
  /** Names the exported clip file. */
  routeId: string
  children?: (playback: { time: number; onSeek: (time: number) => void; duration: number; useRlog: boolean; cabinRecorded?: boolean; routeMap: ReactNode }) => ReactNode
  cabana?: RouteCabanaSource
  onDbc?: (name: string | undefined) => void
  storage?: { client: RouteMediaClient; owner: string; files: RouteFile[] }
  loadLog?: (segment: number, signal: AbortSignal, useRlog?: boolean) => Promise<RouteLog | undefined>
  summary?: RouteSummary
  filesLoading?: boolean
  summaryLoading?: boolean
  selection?: RouteVideoSelection
  initialTime?: number
  clip: RouteClip
  onClip: (clip: RouteClip) => void
  onTime?: (time: number) => void
}

const settingsKey = 'asius.route-player.settings'
/** Overlay data: none, qlog basics, or the full rlog where uploaded (qlog elsewhere). */
type OverlayLog = 'none' | 'qlog' | 'rlog'
const overlayOptions = [
  ['none', 'None'],
  ['qlog', 'qlog'],
  ['rlog', 'rlog'],
] as const
/** A bottom corner shows nothing (''), the map, or a camera file name. */
const slotValue = (value: unknown) => (value === 'map' || cameraNames.some(([name]) => name === value) ? (value as string) : '')
function readPlayerSettings() {
  const defaults = { mainMap: false, cameraName: 'qcamera.mp4', bottomLeft: '', bottomRight: '', rate: 1, loop: false, overlayLog: 'rlog' as OverlayLog }
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) ?? '{}')
    return {
      cameraName: cameraNames.some(([name]) => name === saved?.cameraName) ? (saved.cameraName as string) : defaults.cameraName,
      mainMap: saved?.mainMap === true,
      bottomLeft: saved && 'bottomLeft' in saved ? slotValue(saved.bottomLeft) : defaults.bottomLeft,
      bottomRight: slotValue(saved?.bottomRight),
      rate: typeof saved?.rate === 'number' && saved.rate >= 0.25 && saved.rate <= 3 ? saved.rate : defaults.rate,
      loop: typeof saved?.loop === 'boolean' ? saved.loop : defaults.loop,
      overlayLog: (['none', 'qlog', 'rlog'] as const).find((value) => value === saved?.overlayLog) ?? defaults.overlayLog,
    }
  } catch {
    return defaults
  }
}

/** Drive totals. They do not change with playback time. */
const RouteStatistics = memo(function RouteStatistics({ journey, duration, loading }: { journey: ReturnType<typeof summaryJourney>; duration?: number; loading: boolean }) {
  return (
    <section aria-label="Drive information" aria-busy={loading}>
      <dl className="route-statistics">
        <div>
          <dt>Distance</dt>
          <dd>{journey.meters === undefined ? '—' : distanceLabel(journey.meters)}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{duration === undefined ? '—' : videoTime(duration)}</dd>
        </div>
        <div>
          <dt>Engaged</dt>
          <dd>
            {journey.engaged === undefined ? (
              '—'
            ) : (
              <>
                <span className="route-engagement-ring" aria-hidden="true" style={{ '--engaged': `${journey.engaged * 100}%` } as CSSProperties} />
                {Math.round(journey.engaged * 100)}%
              </>
            )}
          </dd>
        </div>
      </dl>
    </section>
  )
})

export function RoutePlayer({ routeId, children, cabana, onDbc, storage, loadLog, summary, filesLoading = false, summaryLoading = false, selection, initialTime = 0, onTime, clip, onClip }: Props) {
  const [savedSettings] = useState(readPlayerSettings)
  const video = useRef<HTMLVideoElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const fullscreen = useVideoFullscreen(container)
  const settings = useRef<HTMLDivElement>(null)
  const settingsMenu = useRef<HTMLDivElement>(null)
  const position = useRef(initialTime)
  const onTimeRef = useRef(onTime)
  onTimeRef.current = onTime
  // While the clock reloads, ignore its time until it reaches the saved position.
  const restoring = useRef(false)
  const settled = useCallback((element: HTMLVideoElement) => {
    if (restoring.current && Math.abs(element.currentTime - position.current) > 0.5) return false
    restoring.current = false
    return true
  }, [])
  const requestedPosition = useRef<number | undefined>(undefined)
  const previousBaseSegment = useRef(0)
  const resume = useRef(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useLayoutEffect(() => {
    if (!settingsOpen) return
    const menu = settingsMenu.current
    const trigger = settings.current
    const frame = menu?.parentElement
    if (!menu || !trigger || !frame) return
    const placeMenu = () => {
      const bounds = frame.getBoundingClientRect()
      const button = trigger.getBoundingClientRect()
      // The controls sit below the video, so the menu opens over the video's lower edge.
      menu.style.bottom = `${Math.max(8, bounds.bottom - button.top + 6)}px`
      menu.style.right = `${Math.max(8, bounds.right - button.right)}px`
      menu.style.maxHeight = `${Math.max(0, Math.min(button.top, bounds.bottom) - bounds.top - 16)}px`
    }
    const observer = new ResizeObserver(placeMenu)
    observer.observe(frame)
    observer.observe(trigger.parentElement!)
    placeMenu()
    return () => observer.disconnect()
  }, [settingsOpen])
  const [cameraName, setCameraName] = useState(savedSettings.cameraName)
  // The clock: this camera's video drives time, audio, and buffering. Main and the bottom
  // views show it or synchronized copies, so swapping views never reloads a loaded camera.
  const [clockName, setClockName] = useState(savedSettings.mainMap ? 'qcamera.mp4' : savedSettings.cameraName)
  const [mainMap, setMainMap] = useState(savedSettings.mainMap)
  const [bottomLeft, setBottomLeft] = useState(savedSettings.bottomLeft)
  const [bottomRight, setBottomRight] = useState(savedSettings.bottomRight)
  useEffect(() => {
    if (!settingsOpen) return
    const dismiss = (event: PointerEvent) => {
      if (!settings.current?.contains(event.target as Node) && !settingsMenu.current?.contains(event.target as Node)) setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [settingsOpen])
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(initialTime)
  const [canTime, setCanTime] = useState<number>()
  const [waiting, setWaiting] = useState(true)
  const [rate, setRate] = useState(savedSettings.rate)
  const [loop, setLoop] = useState(savedSettings.loop)
  const [playing, setPlaying] = useState(false)
  const [controlsIdle, setControlsIdle] = useState(false)
  // Software HEVC decoding works everywhere but costs CPU. Say so in the settings menu.
  const [decoder, setDecoder] = useState<PlaybackDecoder>()
  const [trimming, setTrimming] = useState(false)
  // An export needs the memory and video decoders that playback holds. While it runs, the
  // player releases its videos and shows a still of the current frame.
  const [exporting, setExporting] = useState<{ still?: string }>()
  const onExportRunning = useCallback((running: boolean) => {
    if (!running) return setExporting(undefined)
    const clock = video.current
    const source = clock?.parentElement?.querySelector<HTMLVideoElement>('.route-main-copy video') ?? (clock && !clock.className ? clock : undefined)
    let still: string | undefined
    if (source && source.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && source.videoWidth) {
      const canvas = document.createElement('canvas')
      canvas.width = source.videoWidth
      canvas.height = source.videoHeight
      canvas.getContext('2d')?.drawImage(source, 0, 0)
      still = canvas.toDataURL('image/jpeg', 0.9)
    }
    setExporting({ still })
  }, [])
  const [mapHovered, setMapHovered] = useState(false)
  const [mapDragging, setMapDragging] = useState(false)
  const [controlsHovered, setControlsHovered] = useState(false)
  const mapPanelRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) setMapHovered(false)
  }, [])
  const idleTimer = useRef<number | undefined>(undefined)
  const playingRef = useRef(playing)
  playingRef.current = playing
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  const scheduleIdle = useCallback(() => {
    window.clearTimeout(idleTimer.current)
    idleTimer.current = undefined
    if (!playingRef.current || settingsOpenRef.current) return
    idleTimer.current = window.setTimeout(() => {
      idleTimer.current = undefined
      setControlsIdle(true)
    }, 2500)
  }, [])
  const showControls = useCallback(() => {
    setControlsIdle((idle) => (idle ? false : idle))
    scheduleIdle()
  }, [scheduleIdle])
  useEffect(() => {
    if (!playing || settingsOpen) {
      window.clearTimeout(idleTimer.current)
      idleTimer.current = undefined
      return
    }
    scheduleIdle()
    return () => {
      window.clearTimeout(idleTimer.current)
      idleTimer.current = undefined
    }
  }, [playing, settingsOpen, scheduleIdle])
  const [size, setSize] = useState({ width: 16, height: 9 })
  const [error, setError] = useState('')
  const [overlayLog, setOverlayLog] = useState(savedSettings.overlayLog)
  const overlays = overlayLog !== 'none'
  // Graphs read the overlay source. Without overlays they still prefer the rlog.
  const useRlog = overlayLog !== 'qlog'
  const hasRlogs = !!storage?.files.some((file) => file.uploadedAt && /^rlog(?:\.|$)/.test(file.name))
  useEffect(() => {
    try {
      localStorage.setItem(settingsKey, JSON.stringify({ mainMap, cameraName, bottomLeft, bottomRight, rate, loop, overlayLog }))
    } catch {
      // Playback still works when browser storage is unavailable.
    }
  }, [mainMap, cameraName, bottomLeft, bottomRight, rate, loop, overlayLog])
  const [settingsPage, setSettingsPage] = useState<'menu' | 'main' | 'left' | 'right' | 'overlays' | 'speed'>('menu')
  const selectedLog = useCallback((segment: number, signal: AbortSignal) => (loadLog ? loadLog(segment, signal, useRlog) : Promise.resolve(undefined)), [loadLog, useRlog])
  const changeRate = (value: number) => {
    setRate(value)
    if (video.current) video.current.playbackRate = value
  }
  const [retry, setRetry] = useState(0)
  const cameras = useMemo(() => cameraOptions(storage?.files ?? []), [storage?.files])
  const camera = cameras.find((value) => value.name === clockName) ?? cameras[0]
  // With the map as Main, the clock keeps playing (Preview after a load). Without GPS, Main
  // shows the clock camera instead, and the saved choice stays Map.
  const mainCamera = mainMap ? camera : (cameras.find((value) => value.name === cameraName) ?? camera)
  const cabin = cameras.find((value) => value.kind === 'driver')
  const returnCamera = useRef<string | undefined>(undefined)
  // Shows a camera as Main. A bottom view showing it trades places with Main. A camera that
  // is not loaded anywhere becomes the clock and loads.
  const showCamera = (name: string) => {
    const main = mainMap ? 'map' : cameraName
    if (bottomLeft === name) setBottomLeft(main)
    else if (bottomRight === name) setBottomRight(main)
    else if (name !== camera?.name) setClockName(name)
    setMainMap(false)
    setCameraName(name)
  }
  // The monitoring icon shows the cabin video, then returns to the previous camera.
  const toggleCabin = () => {
    if (!cabin) return
    if (!mainMap && mainCamera?.kind === 'driver') return showCamera(returnCamera.current ?? cameras[0].name)
    if (mainCamera?.kind !== 'driver') returnCamera.current = mainCamera?.name
    showCamera(cabin.name)
  }
  const toggleCabinRef = useRef(toggleCabin)
  toggleCabinRef.current = toggleCabin
  const onToggleCabin = useCallback(() => toggleCabinRef.current(), [])
  const baseSegment = camera?.files[0]?.segment ?? 0
  const bounds = clipBounds(clip, baseSegment * 60, duration)
  const segment = baseSegment + Math.floor(time / 60)
  // Overlays follow the camera Main shows, per segment.
  const activeCameraName = mainCamera?.files.find((file) => file.segment === segment)?.name ?? mainCamera?.name
  const activeCamera = cameraKind(activeCameraName)
  // Full logs can take longer than eight seconds to decode on Android. Keep
  // the next segment warm throughout playback, including pauses at boundaries.
  const nextOverlaySegment = overlays && (segment + 1) * 60 < bounds.end ? segment + 1 : undefined
  const { log, error: logStatus } = useRouteOverlayLog(loadLog ? selectedLog : undefined, segment, nextOverlaySegment, retry)
  // RecordFront is set when the route starts, so one parsed log answers for the whole route.
  const [cabinRecorded, setCabinRecorded] = useState<boolean>()
  useEffect(() => {
    if (log?.recordFront !== undefined) setCabinRecorded(log.recordFront)
  }, [log])
  const selectionRevision = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!selection || selection.revision === selectionRevision.current) return
    selectionRevision.current = selection.revision
    const next = cameras.find((value) => value.name === selection.name)
    if (!next) return
    setMainMap(false)
    const seek = Math.max(0, (selection.segment - (next.files[0]?.segment ?? 0)) * 60)
    setCameraName(next.name)
    if (next.name === camera?.name && video.current) video.current.currentTime = seek
    else {
      requestedPosition.current = seek
      setClockName(next.name)
    }
    container.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [selection, cameras, camera?.name])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry restarts playback; storage identity and camera files are stable dependencies.
  useEffect(() => {
    const element = video.current
    if (!element || !camera) return
    if (exporting) {
      // Keep this moment while the video has no source. Stay paused after the export.
      restoring.current = true
      resume.current = false
      return
    }
    const abort = new AbortController()
    position.current = requestedPosition.current ?? Math.max(0, position.current + (previousBaseSegment.current - baseSegment) * 60)
    requestedPosition.current = undefined
    // A camera change reloads the clock video, which reports time 0 until it reaches the saved
    // position. Keep the player's time meanwhile, so overlays and logs stay at this moment.
    restoring.current = position.current > 0.5
    previousBaseSegment.current = baseSegment
    let playback: RoutePlayback | undefined
    // Autoplay only the first load. A camera change keeps the paused or playing state.
    element.autoplay = resume.current
    setError('')
    setWaiting(true)
    const fail = (error: unknown) => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    }
    const start = async () => {
      setDecoder(undefined)
      if (storage) playback = new RoutePlayback(element, storageVideoFiles(storage.client, storage.owner, camera.files), fail, { onDecoder: setDecoder })
      if (!playback) return
      await playback.start(position.current)
      if (abort.signal.aborted) return
      setDuration(playback.duration)
      if (resume.current) void element.play().catch(() => {})
    }
    void start().catch(fail)
    return () => {
      abort.abort()
      if (element.readyState >= HTMLMediaElement.HAVE_METADATA) {
        position.current = element.currentTime
        resume.current = !element.paused
      }
      element.pause()
      playback?.destroy()
    }
  }, [camera, baseSegment, storage?.client, storage?.owner, retry, !!exporting])
  const routeDuration = summary?.durationSeconds ?? undefined
  const timelineDuration = summary?.durationSeconds != null ? Math.max(0, summary.durationSeconds - baseSegment * 60) : duration
  const journey = useMemo(() => summaryJourney(summary, baseSegment * 60), [summary, baseSegment])
  const seek = (seconds: number) => {
    if (cabana && (!camera || duration <= 0)) {
      setTime(Math.max(0, seconds))
      onTime?.(Math.max(0, seconds))
      return
    }
    if (video.current && duration > 0) {
      const target = Math.min(Math.max(bounds.start - baseSegment * 60, seconds), bounds.end - baseSegment * 60)
      video.current.currentTime = target
      position.current = target
      setTime(target)
      onTime?.(target + baseSegment * 60)
    }
  }
  const togglePlaying = () => {
    if (!video.current) return
    if (video.current.paused) {
      if (video.current.currentTime + baseSegment * 60 < bounds.start || video.current.currentTime + baseSegment * 60 >= bounds.end - 0.05) video.current.currentTime = bounds.start - baseSegment * 60
      void video.current.play().catch((error) => setError(error.message))
    } else video.current.pause()
  }
  // A tap on Main plays or pauses after a short wait. A second tap within it seeks 5 s back on the
  // left half or forward on the right half, as on YouTube. More quick taps keep seeking.
  const tap = useRef<{ timer?: number; last: number }>({ last: 0 })
  const [seekHint, setSeekHint] = useState<{ side: 'back' | 'forward'; seconds: number; at: number }>()
  const onMainTap = (event: ReactMouseEvent<HTMLElement>) => {
    const frame = event.currentTarget.closest('.route-video-frame') ?? event.currentTarget
    const rect = frame.getBoundingClientRect()
    const side = event.clientX < rect.left + rect.width / 2 ? 'back' : 'forward'
    const now = performance.now()
    const state = tap.current
    if (state.timer === undefined && now - state.last > 400) {
      state.timer = window.setTimeout(() => {
        state.timer = undefined
        togglePlaying()
      }, 250)
      return
    }
    window.clearTimeout(state.timer)
    state.timer = undefined
    state.last = now
    if (video.current) seek(video.current.currentTime + (side === 'back' ? -5 : 5))
    setSeekHint((hint) => ({ side, seconds: hint?.side === side && now - hint.at < 800 ? hint.seconds + 5 : 5, at: now }))
    showControls()
  }
  useEffect(() => {
    if (!seekHint) return
    const timer = window.setTimeout(() => setSeekHint(undefined), 800)
    return () => window.clearTimeout(timer)
  }, [seekHint])
  useEffect(() => () => window.clearTimeout(tap.current.timer), [])
  // Space plays or pauses. Arrows move 5 seconds. Focused controls keep their own keys.
  const keyActions = useRef({ togglePlaying, seek, showControls })
  keyActions.current = { togglePlaying, seek, showControls }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target as Element | null
      if (target?.closest('input, textarea, select, button, a, video, [role="slider"], [contenteditable="true"], [role="dialog"]')) return
      const step = event.key === 'ArrowLeft' ? -5 : event.key === 'ArrowRight' ? 5 : undefined
      if (event.key !== ' ' && step === undefined) return
      const element = video.current
      if (!element) return
      event.preventDefault()
      keyActions.current.showControls()
      if (step === undefined) keyActions.current.togglePlaying()
      else keyActions.current.seek(element.currentTime + step)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  const repeat = (element: HTMLVideoElement) => {
    element.currentTime = bounds.start - baseSegment * 60
    position.current = element.currentTime
    setTime(element.currentTime)
    onTime?.(element.currentTime + baseSegment * 60)
    void element.play().catch((error) => setError(error.message))
  }
  useEffect(() => {
    if (!playing) return
    let request = 0
    let lastTime = position.current
    const tick = () => {
      const element = video.current
      if (element && !element.paused && settled(element) && Math.abs(element.currentTime - lastTime) >= 0.05) {
        lastTime = element.currentTime
        position.current = lastTime
        setTime(lastTime)
        onTimeRef.current?.(lastTime + baseSegment * 60)
      }
      if (playingRef.current) request = window.requestAnimationFrame(tick)
    }
    request = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(request)
  }, [playing, settled, baseSegment])
  const frame = camera ? routeOverlayFrame(log, activeCamera!, time + baseSegment * 60, summary) : undefined
  // The map inset handles its own drags and double taps.
  const showMainMap = mainMap && journey.gps.length > 0
  const onMap = (event: { target: EventTarget }) => !!(event.target as Element).closest('.route-inset, .route-stage-map')
  // Playing without input hides the cursor, and in fullscreen the controls over the video.
  const controlsHidden = controlsIdle && playing && !settingsOpen && !mapHovered && !mapDragging && !controlsHovered
  // The saved choice, also when this drive cannot show it.
  const slotLabel = (value: string) => (value === 'map' ? 'Map' : (cameraNames.find(([name]) => name === value)?.[1] ?? 'None'))
  const mapOption = { name: 'map', label: 'Map', disabled: !journey.gps.length, reason: 'No GPS recorded' }
  const mainOptions = [...cameras.map(({ name, label }) => ({ name, label, disabled: false, reason: '' })), mapOption]
  const cornerOptions = [{ name: '', label: 'None', disabled: false, reason: '' }, ...cameras.map(({ name, label, corner }) => ({ name, label, disabled: !corner, reason: `No ${label} footage is uploaded` })), mapOption]
  const cornerCamera = (value: string) => cameras.find((item) => item.name === value)?.corner
  // The export inputs change with the views, not with playback time.
  const insets = useMemo(() => {
    const view = (value: string): ExportView | undefined => {
      if (value === 'map') return journey.gps.length ? { kind: 'map' } : undefined
      const corner = cameras.find((item) => item.name === value)?.corner
      return corner ? { kind: 'camera', camera: corner } : undefined
    }
    return { left: view(bottomLeft), right: view(bottomRight) }
  }, [cameras, journey, bottomLeft, bottomRight])
  // Double-clicking a bottom view swaps it with Main. Both are already loaded.
  const swapWithMain = (side: 'left' | 'right') => {
    const corner = side === 'left' ? bottomLeft : bottomRight
    ;(side === 'left' ? setBottomLeft : setBottomRight)(mainMap ? 'map' : cameraName)
    if (corner === 'map') setMainMap(true)
    else {
      setMainMap(false)
      setCameraName(corner)
    }
  }
  const mapInset = (side: 'left' | 'right') =>
    journey.gps.length ? (
      <div className={`route-inset route-inset-${side} route-map-inset`} title="Double-click to show this as Main" onDoubleClick={() => swapWithMain(side)}>
        <Suspense fallback={null}>
          <RouteMap inset journey={journey} time={time} />
        </Suspense>
      </div>
    ) : null
  // Where the clock video shows. Other shown cameras play as synchronized copies, keyed by
  // camera so a view change moves a loaded video instead of reloading it.
  const clockSlot = !showMainMap && mainCamera?.name === camera?.name ? 'main' : bottomLeft === camera?.name ? 'left' : bottomRight === camera?.name ? 'right' : 'hidden'
  // In a bottom corner the clock shows only its own footage, not Preview put in for a missing segment.
  const clockSubstituted = !!camera && (camera.files.find((file) => file.segment === segment)?.name ?? camera.name) !== camera.name
  const copies: { slot: 'main' | 'left' | 'right'; camera: CameraOption }[] = []
  for (const [slot, value] of [
    ['main', showMainMap ? '' : (mainCamera?.name ?? '')],
    ['left', bottomLeft],
    ['right', bottomRight],
  ] as const) {
    const option = slot === 'main' ? cameras.find((item) => item.name === value) : cornerCamera(value)
    if (option && option.name !== camera?.name && !copies.some((copy) => copy.camera.name === option.name)) copies.push({ slot, camera: option })
  }
  // Every copy reports its size, so a copy that moves into Main sizes the frame at once.
  const [copySizes, setCopySizes] = useState<Record<string, { width: number; height: number }>>({})
  // Memoized copies get stable handlers, so playback time does not re-render them.
  const copyActions = useRef({ swapWithMain, onMainTap })
  copyActions.current = { swapWithMain, onMainTap }
  const swapLeft = useCallback(() => copyActions.current.swapWithMain('left'), [])
  const swapRight = useCallback(() => copyActions.current.swapWithMain('right'), [])
  const copyTap = useCallback((event: ReactMouseEvent<HTMLElement>) => copyActions.current.onMainTap(event), [])
  const onCopySize = useCallback((next: { width: number; height: number }, name: string) => setCopySizes((sizes) => (sizes[name]?.width === next.width && sizes[name]?.height === next.height ? sizes : { ...sizes, [name]: next })), [])
  const mainCopy = copies.find((copy) => copy.slot === 'main')
  const mainSize = (mainCopy && copySizes[mainCopy.camera.name]) || size
  const player = (
    <div className={`route-recording${cabana ? ' route-cabana' : ''}`}>
      {cabana ? (
        <Suspense fallback={<p role="status">Loading Cabana…</p>}>
          <RouteCabana
            source={cabana}
            onDbc={onDbc}
            time={canTime ?? time + baseSegment * 60}
            onSeek={(target) => {
              if (!camera || target < baseSegment * 60 || target >= baseSegment * 60 + duration) {
                video.current?.pause()
                setCanTime(Math.max(0, target))
              } else {
                setCanTime(undefined)
                seek(target - baseSegment * 60)
              }
            }}
          />
        </Suspense>
      ) : null}
      <div className="route-playback-column">
        {cabana && canTime !== undefined ? (
          <p className="route-notice">
            No video at {videoTime(canTime)}. <Button onClick={() => setCanTime(undefined)}>Return to video</Button>
          </p>
        ) : null}
        <div ref={container} className="route-player video-fullscreen" data-fullscreen={fullscreen.fullscreen} data-controls={controlsHidden ? 'hidden' : undefined} style={{ '--route-video-aspect': mainSize.width / mainSize.height } as CSSProperties} hidden={!!cabana && canTime !== undefined}>
          <div className="video-fullscreen-content">
            {camera ? (
              <>
                <div
                  className={`route-video-frame ${drivingBorder(overlays ? routeDrivingTone(frame) : undefined)}${controlsHidden ? ' route-controls-idle' : ''}`}
                  style={{ aspectRatio: `${mainSize.width}/${mainSize.height}` }}
                  onPointerMove={(event) => {
                    if (!onMap(event)) fullscreen.onPointerMove(event)
                    showControls()
                  }}
                  onPointerLeave={(event) => {
                    // Fullscreen controls sit over the video: moving onto them keeps them shown.
                    if (event.pointerType === 'mouse' && event.buttons === 0 && !(event.relatedTarget instanceof Element && event.relatedTarget.closest('.route-video-controls'))) setControlsIdle(true)
                  }}
                  onPointerDown={(event) => {
                    if (!onMap(event)) fullscreen.onPointerDown(event)
                    showControls()
                  }}
                  onPointerUp={(event) => {
                    if (!onMap(event)) fullscreen.onPointerUp(event, false)
                  }}
                  onPointerCancel={fullscreen.onPointerCancel}
                  onClickCapture={fullscreen.onClickCapture}
                  onKeyDown={showControls}
                >
                  <video
                    ref={video}
                    aria-label="Recorded drive"
                    className={clockSlot === 'main' ? undefined : exporting || clockSlot === 'hidden' || clockSubstituted ? 'route-clock-hidden' : `route-inset route-inset-${clockSlot}`}
                    title={clockSlot === 'left' || clockSlot === 'right' ? 'Double-click to show this as Main' : undefined}
                    tabIndex={0}
                    onClick={clockSlot === 'main' ? onMainTap : undefined}
                    onDoubleClick={clockSlot === 'left' || clockSlot === 'right' ? () => swapWithMain(clockSlot) : undefined}
                    onKeyDown={(event) => {
                      if (event.key !== ' ' && event.key !== 'Enter') return
                      event.preventDefault()
                      togglePlaying()
                    }}
                    playsInline
                    autoPlay
                    muted
                    preload="metadata"
                    poster={blankPoster}
                    onLoadedMetadata={(event) => {
                      const element = event.currentTarget
                      setSize({ width: element.videoWidth || 16, height: element.videoHeight || 9 })
                      element.playbackRate = rate
                    }}
                    onResize={(event) => setSize({ width: event.currentTarget.videoWidth || 16, height: event.currentTarget.videoHeight || 9 })}
                    onTimeUpdate={(event) => {
                      const element = event.currentTarget
                      if (clip.end !== undefined && element.currentTime + baseSegment * 60 >= bounds.end && !element.paused) {
                        if (loop) repeat(element)
                        else element.pause()
                      }
                      // The animation-frame ticker owns updates during playback.
                      if (!element.paused) return
                      if (!settled(element)) return
                      if (Math.abs(element.currentTime - position.current) < 0.001) return
                      position.current = element.currentTime
                      setTime(element.currentTime)
                      onTime?.(element.currentTime + baseSegment * 60)
                    }}
                    onEnded={(event) => {
                      if (loop) repeat(event.currentTarget)
                    }}
                    onWaiting={() => setWaiting(true)}
                    onSeeking={() => setWaiting(true)}
                    onSeeked={() => setWaiting(false)}
                    onCanPlay={() => setWaiting(false)}
                    onPlaying={() => setWaiting(false)}
                    onPlay={() => {
                      setPlaying(true)
                      showControls()
                    }}
                    onPause={() => setPlaying(false)}
                    onError={() => setError('Video could not load. Try another camera.')}
                  />
                  {exporting?.still && !showMainMap ? <img className="route-export-still" src={exporting.still} alt="" /> : null}
                  {showMainMap ? (
                    <div className="route-stage-map">
                      <Suspense fallback={<div className="route-map-empty">Loading map…</div>}>
                        <RouteMap fixed journey={journey} time={time} onSeek={seek} onDraggingChange={setMapDragging} />
                      </Suspense>
                    </div>
                  ) : null}
                  {overlays ? (
                    <RouteVideoOverlay
                      frame={frame}
                      camera={activeCamera!}
                      width={mainSize.width}
                      height={mainSize.height}
                      telemetryLoaded={!!log}
                      roadGraphics={!showMainMap}
                       driverCamera={cabin ? { active: !showMainMap && mainCamera?.kind === 'driver', onToggle: onToggleCabin } : undefined}
                    />
                  ) : null}
                  {seekHint ? (
                    <span key={seekHint.at} className={`route-seek-hint ${seekHint.side}`} aria-hidden="true">
                      {seekHint.side === 'back' ? <ChevronsLeft size={24} /> : <ChevronsRight size={24} />}
                      {seekHint.side === 'back' ? '−' : '+'}
                      {seekHint.seconds} s
                    </span>
                  ) : null}
                  {(exporting ? [] : copies).map((copy) => (
                    <RouteSecondaryVideo
                      key={copy.camera.name}
                      slot={copy.slot}
                      video={video}
                      camera={copy.camera}
                      storage={storage}
                      baseSegment={baseSegment}
                      onSwap={copy.slot === 'main' ? undefined : copy.slot === 'left' ? swapLeft : swapRight}
                      onToggle={copy.slot === 'main' ? copyTap : undefined}
                      onSize={onCopySize}
                    />
                  ))}
                  {bottomLeft === 'map' ? mapInset('left') : null}
                  {bottomRight === 'map' ? mapInset('right') : null}
                  {error ? (
                    <div className="route-playback-error" role="alert">
                      <strong>Unable to play this recording</strong>
                      <span>Retry the recording or use an updated browser.</span>
                      <Button onClick={() => setRetry(retry + 1)}>Retry playback</Button>
                      <details>
                        <summary>Details</summary>
                        <p>{error}</p>
                      </details>
                    </div>
                  ) : showMainMap || exporting ? null : waiting ? (
                    <span className="route-loading" role="status" aria-label="Buffering recording">
                      <LoaderCircle size={32} className="animate-spin" />
                    </span>
                  ) : !playing ? (
                    <Button className="route-center-play" aria-label="Start recording playback" onClick={togglePlaying}>
                      <Play size={30} fill="currentColor" />
                    </Button>
                  ) : null}
                  {settingsOpen ? (
                    <div
                      className="route-settings-menu"
                      ref={settingsMenu}
                      role="group"
                      aria-label="Playback settings"
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setSettingsOpen(false)
                      }}
                    >
                      {settingsPage === 'menu' ? (
                        <>
                          {(
                            [
                              ['main', 'Main', mainMap ? 'Map' : mainCamera.label],
                              ['left', 'Bottom left', slotLabel(bottomLeft)],
                              ['right', 'Bottom right', slotLabel(bottomRight)],
                            ] as const
                          ).map(([page, label, value]) => (
                            <button type="button" key={page} onClick={() => setSettingsPage(page)}>
                              <span>{label}</span>
                              <span className="route-setting-value">
                                {value}
                                <ChevronRight size={16} />
                              </span>
                            </button>
                          ))}
                          <button type="button" onClick={() => setSettingsPage('speed')}>
                            <span>Playback speed</span>
                            <span className="route-setting-value">
                              {rate}x<ChevronRight size={16} />
                            </span>
                          </button>
                          <button type="button" role="switch" aria-checked={loop} onClick={() => setLoop(!loop)}>
                            <span>Loop</span>
                            <span className="route-setting-switch" />
                          </button>
                          <button type="button" aria-label="Driving overlays" disabled={!loadLog} onClick={() => setSettingsPage('overlays')}>
                            <span>Overlays</span>
                            <span className="route-setting-value">
                              {overlayOptions.find(([value]) => value === overlayLog)?.[1]}
                              <ChevronRight size={16} />
                            </span>
                          </button>
                          {decoder?.mode === 'software' ? (
                            <p className="route-setting-note" role="status">
                              Software decoding: this browser cannot play HEVC video, so the app converts it. Playback uses more CPU.
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <button type="button" className="route-settings-back" onClick={() => setSettingsPage('menu')}>
                            <ChevronLeft size={18} />
                            {settingsPage === 'main' ? 'Main' : settingsPage === 'left' ? 'Bottom left' : settingsPage === 'right' ? 'Bottom right' : settingsPage === 'overlays' ? 'Overlays' : 'Playback speed'}
                          </button>
                          {settingsPage === 'overlays' ? (
                            overlayOptions.map(([value, label]) => (
                              <button
                                type="button"
                                key={value}
                                aria-pressed={overlayLog === value}
                                title={value === 'rlog' && !hasRlogs ? 'No rlog is uploaded. Uses the qlog.' : value === 'rlog' ? 'Segments without an rlog use the qlog.' : undefined}
                                onClick={() => {
                                  setOverlayLog(value)
                                  setSettingsPage('menu')
                                }}
                              >
                                <span>{label}</span>
                                {overlayLog === value ? <Check size={18} /> : null}
                              </button>
                            ))
                          ) : settingsPage !== 'speed' ? (
                            (settingsPage === 'main' ? mainOptions : cornerOptions).map(({ name, label, disabled, reason }) => {
                              const selected = (settingsPage === 'main' ? (mainMap ? 'map' : cameraName) : settingsPage === 'left' ? bottomLeft : bottomRight) === name
                              return (
                                <button
                                  type="button"
                                  key={name}
                                  aria-pressed={selected}
                                  disabled={disabled}
                                  title={disabled ? reason : undefined}
                                  onClick={() => {
                                    if (settingsPage === 'main') {
                                      if (name === 'map') setMainMap(true)
                                      else showCamera(name)
                                    } else (settingsPage === 'left' ? setBottomLeft : setBottomRight)(name)
                                    setSettingsPage('menu')
                                  }}
                                >
                                  <span>{label}</span>
                                  {selected ? <Check size={18} /> : null}
                                </button>
                              )
                            })
                          ) : (
                            <>
                              <div className="route-speed-value">{rate.toFixed(2)}x</div>
                              <input aria-label="Playback speed" type="range" min="0.25" max="3" step="0.25" value={rate} onChange={(event) => changeRate(Number(event.target.value))} />
                              <div className="route-speed-presets">
                                {[0.5, 1, 1.25, 1.5, 2, 3].map((value) => (
                                  <button type="button" key={value} aria-pressed={rate === value} onClick={() => changeRate(value)}>
                                    {value}x
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
                <div
                  className="route-video-controls"
                  onPointerMove={showControls}
                  onPointerDown={showControls}
                  onPointerEnter={(event) => setControlsHovered(event.pointerType === 'mouse')}
                  onPointerLeave={() => setControlsHovered(false)}
                >
                  <div className="route-playback-controls">
                    <Button aria-label={playing ? 'Pause recording' : 'Play recording'} onClick={togglePlaying}>
                      {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                    </Button>
                    <RouteAudio video={video} storage={storage} baseSegment={baseSegment} clockIsPreview={camera?.name === 'qcamera.mp4'} />
                    <span className="route-video-time">
                      {videoTime(time)} <span>/ {videoTime(duration)}</span>
                    </span>
                    {!cabana ? (
                      <RouteExport
                        key={`${mainCamera.name}:${mainMap}:${bottomLeft}:${bottomRight}:${bounds.start}:${bounds.end}:${rate}:${overlayLog}`}
                        routeId={routeId}
                        mainMap={showMainMap}
                        insets={insets}
                        journey={journey}
                        storage={storage}
                        camera={mainCamera}
                        start={bounds.start}
                        end={bounds.end}
                        rate={rate}
                        overlays={overlays}
                        summary={summary}
                        loadLog={selectedLog}
                        trimming={trimming}
                        onRunning={onExportRunning}
                      />
                    ) : null}
                    <Button className="route-trim-toggle" aria-label="Trim clip" title="Trim clip" aria-pressed={trimming} onClick={() => setTrimming(!trimming)}>
                      <Scissors size={18} />
                    </Button>
                    <div className="route-settings" ref={settings}>
                      <Button
                        aria-label="Playback settings"
                        aria-expanded={settingsOpen}
                        onClick={() => {
                          setSettingsPage('menu')
                          setSettingsOpen(!settingsOpen)
                        }}
                      >
                        <Settings size={19} />
                      </Button>
                    </div>
                    <Button aria-label={fullscreen.fullscreen ? 'Exit fullscreen recording' : 'Fullscreen recording'} onClick={fullscreen.toggle}>
                      {fullscreen.fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
                    </Button>
                  </div>
                  <RouteTimeline
                    duration={timelineDuration}
                    time={time}
                    base={baseSegment * 60}
                    intervals={journey.intervals}
                    clip={clip}
                    trimming={trimming}
                    onClip={(next) => {
                      onClip(next)
                      const target = clipBounds(next, baseSegment * 60, duration).start - baseSegment * 60
                      if (video.current) {
                        video.current.currentTime = target
                        position.current = target
                      }
                      setTime(target)
                    }}
                    onSeek={seek}
                  />
                </div>
              </>
            ) : (
              <div className="route-video-frame route-video-placeholder" style={{ aspectRatio: '16/9' }} role="status">
                {filesLoading ? 'Loading video…' : cabana ? 'No video uploaded for this route.' : 'No video available yet. Select a file below to request its upload.'}
              </div>
            )}
          </div>
        </div>

        {overlays && logStatus ? (
          <p className="route-notice" role="status">
            {logStatus}
          </p>
        ) : null}
        {!cabana ? <RouteStatistics journey={journey} duration={routeDuration} loading={summaryLoading} /> : null}
      </div>
    </div>
  )
  return (
    <>
      {player}
      {children?.({
        time: time + baseSegment * 60,
        onSeek: (target) => {
          showControls()
          seek(target - baseSegment * 60)
        },
        duration: routeDuration ?? baseSegment * 60 + duration,
        useRlog,
        cabinRecorded,
        routeMap: (
          <div
            ref={mapPanelRef}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') setMapHovered(true)
              showControls()
            }}
            onPointerLeave={() => {
              setMapHovered(false)
              showControls()
            }}
          >
            {journey.gps.length ? (
              <Suspense fallback={<div className="route-map-empty">Loading map…</div>}>
                <RouteMap journey={journey} time={time} onSeek={seek} onDraggingChange={setMapDragging} />
              </Suspense>
            ) : (
              <div className="route-map-empty">
                <MapPin size={28} />
                <strong>{summaryLoading ? 'Loading route…' : 'No GPS recorded'}</strong>
              </div>
            )}
          </div>
        ),
      })}
    </>
  )
}
