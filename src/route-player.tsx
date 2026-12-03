import { useVideoFullscreen } from './use-video-fullscreen.ts'
import { fetchDemoAsset } from './demo-asset.ts'
import type { RouteCabanaSource } from './route-cabana.tsx'
import { cameraFiles, cameraKind } from './route-cameras.ts'
import { RouteAudio } from './route-audio.tsx'
import { RouteSecondaryVideo } from './route-secondary-video.tsx'
import { RouteExport } from './route-export.tsx'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'
import { RouteTimeline, clipBounds } from './route-timeline.tsx'
import type { RouteClip } from './route-location.ts'
import { Check, ChevronLeft, ChevronRight, Settings, LoaderCircle, MapPin, Maximize, Minimize, Pause, Play } from 'lucide-react'
import { type CSSProperties, type ReactNode, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { routeOverlayFrame } from './route-overlay-frame.ts'
import { RouteVideoOverlay } from './route-video-overlay.tsx'
import { useRouteOverlayLog } from './route-overlay-loader.ts'
import type { RouteFile, RouteSummary } from './storage/schema.ts'
import { RoutePlayback } from './route-playback.ts'
import { type RouteLog } from './route-log.ts'
import { routeJourney, summaryJourney } from './route-journey.ts'
import { distanceLabel } from './navigation-api.ts'
import { Button } from './ui.tsx'
import './in-car.css'

const RouteCabana = lazy(() => import('./route-cabana.tsx'))
const RouteMap = lazy(() => import('./route-map.tsx'))

export const videoTime = (time: number) => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`
export type RouteVideoSelection = { name: string; segment: number; revision: number }
type Props = {
  children?: (playback: { time: number; onSeek: (time: number) => void; duration: number; useRlog: boolean; routeMap: ReactNode }) => ReactNode
  cabana?: RouteCabanaSource
  onDbc?: (name: string | undefined) => void
  storage?: { client: RouteMediaClient; owner: string; files: RouteFile[] }
  demo?: boolean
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
const cameraNames = [
  ['qcamera.mp4', 'Preview', 'road'],
  ['fcamera.mp4', 'Road', 'road'],
  ['ecamera.mp4', 'Wide', 'wideRoad'],
  ['dcamera.mp4', 'Cabin', 'driver'],
] as const

const settingsKey = 'asius.route-player.settings'
function readPlayerSettings() {
  const defaults = { cameraName: 'qcamera.mp4', secondaryCameraName: '', rate: 1, loop: false, overlays: true, useRlog: true, softwareHevc: false }
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) ?? '{}')
    return {
      cameraName: cameraNames.some(([name]) => name === saved?.cameraName) ? (saved.cameraName as string) : defaults.cameraName,
      secondaryCameraName: cameraNames.some(([name]) => name === saved?.secondaryCameraName) ? (saved.secondaryCameraName as string) : '',
      rate: typeof saved?.rate === 'number' && saved.rate >= 0.25 && saved.rate <= 3 ? saved.rate : defaults.rate,
      loop: typeof saved?.loop === 'boolean' ? saved.loop : defaults.loop,
      overlays: typeof saved?.overlays === 'boolean' ? saved.overlays : defaults.overlays,
      useRlog: typeof saved?.useRlog === 'boolean' ? saved.useRlog : defaults.useRlog,
      // The old softwareHevc field stored the forced-software testing default.
      // Keep other preferences, but start automatic decoding for existing users.
      softwareHevc: saved?.hevcDecoder === 'software',
    }
  } catch {
    return defaults
  }
}

export function RoutePlayer({ children, cabana, onDbc, storage, demo, loadLog, summary, filesLoading = false, summaryLoading = false, selection, initialTime = 0, onTime, clip, onClip }: Props) {
  const [savedSettings] = useState(readPlayerSettings)
  const video = useRef<HTMLVideoElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const fullscreen = useVideoFullscreen(container)
  const settings = useRef<HTMLDivElement>(null)
  const settingsMenu = useRef<HTMLDivElement>(null)
  const position = useRef(initialTime)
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
      menu.style.bottom = `${bounds.bottom - button.top + 6}px`
      menu.style.right = `${bounds.right - button.right}px`
      menu.style.maxHeight = `${Math.max(0, button.top - bounds.top - 14)}px`
    }
    const observer = new ResizeObserver(placeMenu)
    observer.observe(frame)
    observer.observe(trigger.parentElement!)
    placeMenu()
    return () => observer.disconnect()
  }, [settingsOpen])
  const [cameraName, setCameraName] = useState(savedSettings.cameraName)
  const [secondaryCameraName, setSecondaryCameraName] = useState(savedSettings.secondaryCameraName)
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
  const [mapHovered, setMapHovered] = useState(false)
  const [mapDragging, setMapDragging] = useState(false)
  const mapPanelRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) setMapHovered(false)
  }, [])
  const [lastInteraction, setLastInteraction] = useState(() => performance.now())
  const showControls = () => {
    setControlsIdle(false)
    setLastInteraction(performance.now())
  }
  useEffect(() => {
    if (!playing || settingsOpen) return
    const timer = window.setTimeout(() => setControlsIdle(true), Math.max(0, lastInteraction + 2500 - performance.now()))
    return () => window.clearTimeout(timer)
  }, [playing, settingsOpen, lastInteraction])
  const [size, setSize] = useState({ width: 16, height: 9 })
  const [error, setError] = useState('')
  const [overlays, setOverlays] = useState(savedSettings.overlays)
  const [useRlog, setUseRlog] = useState(savedSettings.useRlog)
  const hasRlogs = demo || !!storage?.files.some((file) => file.uploadedAt && /^rlog(?:\.|$)/.test(file.name))
  const [softwareHevc, setSoftwareHevc] = useState(savedSettings.softwareHevc)
  useEffect(() => {
    try {
      localStorage.setItem(settingsKey, JSON.stringify({ cameraName, secondaryCameraName, rate, loop, overlays, useRlog, hevcDecoder: softwareHevc ? 'software' : 'auto' }))
    } catch {
      // Playback still works when browser storage is unavailable.
    }
  }, [cameraName, secondaryCameraName, rate, loop, overlays, useRlog, softwareHevc])
  const [settingsPage, setSettingsPage] = useState<'main' | 'camera' | 'secondary' | 'speed'>('main')
  const selectedLog = useCallback((segment: number, signal: AbortSignal) => (loadLog ? loadLog(segment, signal, useRlog) : Promise.resolve(undefined)), [loadLog, useRlog])
  const changeRate = (value: number) => {
    setRate(value)
    if (video.current) video.current.playbackRate = value
  }
  const [retry, setRetry] = useState(0)
  const cameras = useMemo(
    () =>
      cameraNames.flatMap(([name, label, kind]) => {
        const files = cameraFiles(storage?.files ?? [], name)
        return files.length || demo ? [{ name, label, kind, files }] : []
      }),
    [storage?.files, demo],
  )
  const camera = cameras.find((value) => value.name === cameraName) ?? cameras[0]
  const secondaryCamera = cameras.find((value) => value.name === secondaryCameraName)
  const baseSegment = camera?.files[0]?.segment ?? 0
  const bounds = clipBounds(clip, baseSegment * 60, duration)
  const segment = baseSegment + Math.floor(time / 60)
  const activeCameraName = camera?.files.find((file) => file.segment === segment)?.name ?? camera?.name
  const activeCamera = demo ? camera?.kind : cameraKind(activeCameraName)
  // Full logs can take longer than eight seconds to decode on Android. Keep
  // the next segment warm throughout playback, including pauses at boundaries.
  const nextOverlaySegment = overlays && (segment + 1) * 60 < bounds.end ? segment + 1 : undefined
  const { log, error: logStatus } = useRouteOverlayLog(loadLog ? selectedLog : undefined, segment, nextOverlaySegment, retry)
  const selectionRevision = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!selection || selection.revision === selectionRevision.current) return
    selectionRevision.current = selection.revision
    const next = cameras.find((value) => value.name === selection.name)
    if (!next) return
    const seek = Math.max(0, (selection.segment - (next.files[0]?.segment ?? 0)) * 60)
    if (next.name === camera?.name && video.current) video.current.currentTime = seek
    else {
      requestedPosition.current = seek
      setCameraName(next.name)
    }
    container.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [selection, cameras, camera?.name])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry restarts playback; storage identity and camera files are stable dependencies.
  useEffect(() => {
    const element = video.current
    if (!element || !camera) return
    const abort = new AbortController()
    position.current = requestedPosition.current ?? Math.max(0, position.current + (previousBaseSegment.current - baseSegment) * 60)
    requestedPosition.current = undefined
    previousBaseSegment.current = baseSegment
    let playback: RoutePlayback | undefined
    let demoUrl: string | undefined
    setError('')
    setWaiting(true)
    const fail = (error: unknown) => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    }
    const start = async () => {
      if (demo) {
        const path = camera.kind === 'wideRoad' ? '/demo-wide-road.mp4' : camera.kind === 'driver' ? '/demo-driver.mp4' : '/demo-road.mp4'
        const response = await fetchDemoAsset(path, { signal: abort.signal })
        const blob = await response.blob()
        abort.signal.throwIfAborted()
        // Static hosting can omit range support. A local Blob keeps this short
        // downloaded sample seekable, including graph and timeline interactions.
        demoUrl = URL.createObjectURL(blob)
        element.src = demoUrl
        return
      }
      if (storage) playback = new RoutePlayback(element, storageVideoFiles(storage.client, storage.owner, camera.files), fail, { hevcDecoder: softwareHevc ? 'software' : 'auto' })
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
      if (demo) {
        element.removeAttribute('src')
        element.load()
        if (demoUrl) URL.revokeObjectURL(demoUrl)
      }
    }
  }, [camera, baseSegment, storage?.client, storage?.owner, demo, retry, softwareHevc])
  const routeDuration = summary?.durationSeconds ?? (demo && duration > 0 ? duration : undefined)
  const timelineDuration = summary?.durationSeconds != null ? Math.max(0, summary.durationSeconds - baseSegment * 60) : duration
  const recordedJourney = useMemo(() => summaryJourney(summary, baseSegment * 60), [summary, baseSegment])
  const demoJourney = useMemo(() => (demo && log ? routeJourney(new Map([[0, log]]), 0, duration) : undefined), [demo, log, duration])
  const journey = demoJourney ?? recordedJourney
  const seek = (seconds: number) => {
    if (cabana && (!camera || duration <= 0)) {
      setTime(Math.max(0, seconds))
      onTime?.(Math.max(0, seconds))
      return
    }
    if (video.current && duration > 0) {
      const target = Math.min(Math.max(bounds.start - baseSegment * 60, seconds), bounds.end - baseSegment * 60)
      video.current.currentTime = target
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
  const repeat = (element: HTMLVideoElement) => {
    element.currentTime = bounds.start - baseSegment * 60
    setTime(element.currentTime)
    onTime?.(element.currentTime + baseSegment * 60)
    void element.play().catch((error) => setError(error.message))
  }
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => {
      if (video.current) setTime(video.current.currentTime)
    }, 50)
    return () => clearInterval(timer)
  }, [playing])
  const frame = camera ? routeOverlayFrame(log, activeCamera!, time + baseSegment * 60, summary) : undefined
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
        <div ref={container} className="route-player video-fullscreen" data-fullscreen={fullscreen.fullscreen} hidden={!!cabana && canTime !== undefined}>
          <div className="video-fullscreen-content">
            {camera ? (
              <div
                className={`route-video-frame${controlsIdle && playing && !settingsOpen && !mapHovered && !mapDragging ? ' route-controls-idle' : ''}`}
                style={{ aspectRatio: `${size.width}/${size.height}`, '--route-video-aspect': size.width / size.height } as CSSProperties}
                onPointerMove={(event) => {
                  fullscreen.onPointerMove(event)
                  showControls()
                }}
                onPointerLeave={(event) => {
                  if (event.pointerType === 'mouse' && event.buttons === 0) setControlsIdle(true)
                }}
                onPointerDown={(event) => {
                  fullscreen.onPointerDown(event)
                  showControls()
                }}
                onPointerUp={(event) => fullscreen.onPointerUp(event, false)}
                onPointerCancel={fullscreen.onPointerCancel}
                onClickCapture={fullscreen.onClickCapture}
                onKeyDown={showControls}
              >
                <video
                  ref={video}
                  aria-label="Recorded drive"
                  tabIndex={0}
                  onClick={togglePlaying}
                  onKeyDown={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return
                    event.preventDefault()
                    togglePlaying()
                  }}
                  playsInline
                  autoPlay
                  muted
                  preload="metadata"
                  onLoadedMetadata={(event) => {
                    const element = event.currentTarget
                    setSize({ width: element.videoWidth || 16, height: element.videoHeight || 9 })
                    if (demo && Number.isFinite(element.duration)) setDuration(element.duration)
                    element.playbackRate = rate
                    if (demo) {
                      element.currentTime = Math.min(position.current, element.duration)
                      if (resume.current) void element.play().catch(() => {})
                    }
                  }}
                  onResize={(event) => setSize({ width: event.currentTarget.videoWidth || 16, height: event.currentTarget.videoHeight || 9 })}
                  onDurationChange={(event) => {
                    if (demo && Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration)
                  }}
                  onTimeUpdate={(event) => {
                    const element = event.currentTarget
                    if (clip.end !== undefined && element.currentTime + baseSegment * 60 >= bounds.end && !element.paused) {
                      if (loop) repeat(element)
                      else element.pause()
                    }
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
                {overlays ? <RouteVideoOverlay frame={frame} camera={activeCamera!} width={size.width} height={size.height} telemetryLoaded={!!log} /> : null}
                {secondaryCamera ? <RouteSecondaryVideo video={video} camera={secondaryCamera} storage={storage} demo={demo} baseSegment={baseSegment} softwareHevc={softwareHevc} /> : null}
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
                ) : waiting ? (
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
                    {settingsPage === 'main' ? (
                      <>
                        <button type="button" onClick={() => setSettingsPage('camera')}>
                          <span>Camera</span>
                          <span className="route-setting-value">
                            {camera.label}
                            <ChevronRight size={16} />
                          </span>
                        </button>
                        <button type="button" onClick={() => setSettingsPage('secondary')}>
                          <span>Second video</span>
                          <span className="route-setting-value">
                            {secondaryCamera?.label ?? 'None'}
                            <ChevronRight size={16} />
                          </span>
                        </button>
                        <button type="button" onClick={() => setSettingsPage('speed')}>
                          <span>Playback speed</span>
                          <span className="route-setting-value">
                            {rate}x<ChevronRight size={16} />
                          </span>
                        </button>
                        <button type="button" role="switch" aria-checked={softwareHevc} disabled={demo} onClick={() => setSoftwareHevc(!softwareHevc)}>
                          <span>Software HEVC decoding</span>
                          <span className="route-setting-switch" />
                        </button>
                        <button type="button" role="switch" aria-checked={loop} onClick={() => setLoop(!loop)}>
                          <span>Loop</span>
                          <span className="route-setting-switch" />
                        </button>
                        <button type="button" role="switch" aria-checked={overlays} aria-label="Driving overlays" disabled={!loadLog} onClick={() => setOverlays(!overlays)}>
                          <span>Overlays</span>
                          <span className="route-setting-switch" />
                        </button>
                        <button type="button" role="switch" aria-checked={useRlog && hasRlogs} disabled={!loadLog || !hasRlogs} title={!hasRlogs ? 'Upload an rlog to enable full log data.' : undefined} onClick={() => setUseRlog(!useRlog)}>
                          <span>Use rlog</span>
                          <span className="route-setting-switch" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="route-settings-back" onClick={() => setSettingsPage('main')}>
                          <ChevronLeft size={18} />
                          {settingsPage === 'camera' ? 'Camera' : settingsPage === 'secondary' ? 'Second video' : 'Playback speed'}
                        </button>
                        {settingsPage === 'secondary' ? (
                          [{ name: '', label: 'None' }, ...cameras].map(({ name, label }) => (
                            <button
                              type="button"
                              key={name}
                              aria-pressed={secondaryCameraName === name}
                              onClick={() => {
                                setSecondaryCameraName(name)
                                setSettingsPage('main')
                              }}
                            >
                              <span>{label}</span>
                              {secondaryCameraName === name ? <Check size={18} /> : null}
                            </button>
                          ))
                        ) : settingsPage === 'camera' ? (
                          cameras.map(({ name, label }) => (
                            <button
                              type="button"
                              key={name}
                              aria-pressed={camera.name === name}
                              onClick={() => {
                                setCameraName(name)
                                setSettingsPage('main')
                              }}
                            >
                              <span>{label}</span>
                              {camera.name === name ? <Check size={18} /> : null}
                            </button>
                          ))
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
                <div className="route-video-controls">
                  <div className="route-playback-controls">
                    <Button aria-label={playing ? 'Pause recording' : 'Play recording'} onClick={togglePlaying}>
                      {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                    </Button>
                    <RouteAudio video={video} storage={storage} baseSegment={baseSegment} />
                    <span className="route-video-time">
                      {videoTime(time)} <span>/ {videoTime(duration)}</span>
                    </span>
                    {!cabana ? (
                      <RouteExport
                        key={`${camera.name}:${bounds.start}:${bounds.end}:${rate}:${overlays}:${useRlog}`}
                        storage={storage}
                        demo={demo}
                        camera={camera}
                        start={bounds.start}
                        end={bounds.end}
                        rate={rate}
                        overlays={overlays}
                        summary={summary}
                        overlayWidth={container.current?.clientWidth}
                        softwareHevc={softwareHevc}
                        loadLog={selectedLog}
                      />
                    ) : null}
                    <div className="route-settings" ref={settings}>
                      <Button
                        aria-label="Playback settings"
                        aria-expanded={settingsOpen}
                        onClick={() => {
                          setSettingsPage('main')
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
                    onClip={(next) => {
                      onClip(next)
                      const target = clipBounds(next, baseSegment * 60, duration).start - baseSegment * 60
                      if (video.current) video.current.currentTime = target
                      setTime(target)
                    }}
                    onSeek={seek}
                  />
                </div>
              </div>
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
        {!cabana ? (
          <section aria-label="Drive information" aria-busy={summaryLoading}>
            <dl className="route-statistics">
              <div>
                <dt>Distance</dt>
                <dd>{journey.meters === undefined ? '—' : distanceLabel(journey.meters)}</dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{routeDuration === undefined ? '—' : videoTime(routeDuration)}</dd>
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
        ) : null}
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
