import { RouteDetails } from './route-details.tsx'
import { RouteActions } from './route-actions.tsx'
import { BackButton } from './page-back.tsx'
import { ChevronRight, Star, Trash2 } from 'lucide-react'
import { useDemoRoutePreservation } from './demo-route-preservation.ts'
import { RouteStorageIndicator } from './route-storage.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouteLocation } from './route-location.ts'
import type { RoutesProps } from './hosted-routes.tsx'
import { RoutePlayer, type RouteVideoSelection } from './route-player.tsx'
import { RouteFiles, routeFileLabel, type RouteBrowserFile } from './route-files.tsx'
import { RouteTimelineEvents } from './route-timeline.tsx'
import { RouteTown, RouteTrip } from './route-town.tsx'
import { readDemoLog } from './demo-log.ts'
import { fetchDemoAsset } from './demo-asset.ts'
import { useRouteLogLoader } from './route-log-loader.ts'
import type { RouteSummary } from './storage/schema.ts'
import { formatRouteDateTime, formatRouteDay, formatTime } from './time-format.ts'
import { Button, IconButton, SegmentedControl } from './ui.tsx'
import { DEVICE_METHODS } from './device-methods.ts'

const DEMO_ROUTE_START_MS = 1796832004200
const DEMO_ROUTE_DATE = new Date(DEMO_ROUTE_START_MS)
const DEMO_ROUTE_SUMMARY: RouteSummary = {
  routeId: 'demo-drive',
  program: 'openpilot',
  status: 'complete',
  startTime: DEMO_ROUTE_START_MS,
  durationSeconds: 60,
  distanceMeters: 453,
  engagedSeconds: 51,
  startLocation: { latitude: 58.364145, longitude: 26.740504 },
  endLocation: { latitude: 58.368026, longitude: 26.741666 },
  events: [
    { start: 0.2, end: 50.9, state: 'engaged' },
    { start: 50.9, end: 59.9, state: 'disengaged' },
  ],
  info: {
    openpilotVersion: '1.0.0-demo',
    gitBranch: 'master',
    gitCommit: 'demo001',
    gitRemote: 'https://github.com/asiusai/openpilot',
    deviceType: 'asius-v0',
    carFingerprint: 'TESLA_MODEL_3',
    carBrand: 'tesla',
  },
}
const footage: Record<string, string> = { 'qcamera.mp4': '/demo-road.mp4', 'fcamera.mp4': '/demo-road.mp4', 'ecamera.mp4': '/demo-wide-road.mp4', 'dcamera.mp4': '/demo-driver.mp4', 'rlog.zst': '/demo-route-rlog.zst' }
export function DemoRoutes({ appClient, owner, uploads, onBack, children }: RoutesProps) {
  const routeLocation = useRouteLocation(owner!)
  const preservation = useDemoRoutePreservation(owner!)
  const [preservedOnly, setPreservedOnly] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const selected = !deleted && routeLocation.id === 'demo-drive'
  const [revision, setRevision] = useState(0)
  const [files, setFiles] = useState<RouteBrowserFile[]>([])
  const [selection, setSelection] = useState<RouteVideoSelection>()
  const [dbcName, setDbcName] = useState<string>()
  const [queued, setQueued] = useState(new Set<string>())
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({})
  const [uploadError, setUploadError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [assetError, setAssetError] = useState('')
  const [assetRetry, setAssetRetry] = useState(0)
  const [downloadError, setDownloadError] = useState('')
  const [downloading, setDownloading] = useState('')
  const upload = async (requested: RouteBrowserFile[]) => {
    setUploading(true)
    setUploadError('')
    try {
      const result = DEVICE_METHODS.requestRouteUpload.result.parse(await appClient.callMethod(owner!, 'requestRouteUpload', { paths: requested.map((file) => file.path) }))
      setFiles((current) => current.map((file) => (result.uploaded.includes(file.path) ? { ...file, bundled: true } : file)))
      setQueued((current) => new Set([...current, ...result.queued]))
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error))
    } finally {
      setUploading(false)
    }
  }
  useEffect(() => {
    if (!queued.size) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const progress = DEVICE_METHODS.getRouteUploadProgress.result.parse(await appClient.callMethod(owner!, 'getRouteUploadProgress', {}))
        if (!active) return
        if (!progress) {
          setFiles((current) => current.map((file) => (queued.has(file.path) ? { ...file, bundled: true } : file)))
          setQueued(new Set())
          setUploadProgress({})
          return
        }
        setUploadProgress((current) => ({ ...current, [progress.path]: progress.total ? progress.sent / progress.total : 0 }))
      } catch (error) {
        if (active) {
          setUploadError(String(error))
          setQueued(new Set())
        }
        return
      }
      if (active) timer = setTimeout(poll, 300)
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [appClient, owner, queued])
  const position = useRef(0)
  const onTime = useCallback((time: number) => {
    position.current = time
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry reloads failed hosted sample metadata.
  useEffect(() => {
    const abort = new AbortController()
    setAssetError('')
    void Promise.all(
      Object.entries(footage).map(async ([name, path]) => {
        const response = await fetchDemoAsset(path, { head: true, signal: abort.signal })
        const size = Number(response.headers.get('content-range')?.split('/')[1] ?? response.headers.get('content-length')) || 0
        return { name, path: `recordings/demo-drive/files/0/${name}`, segment: 0, size, bundled: name !== 'fcamera.mp4' }
      }),
    )
      .then((files) => {
        if (!abort.signal.aborted) setFiles(files)
      })
      .catch((error) => {
        if (!abort.signal.aborted) setAssetError(error instanceof Error ? error.message : String(error))
      })
    return () => abort.abort()
  }, [assetRetry])
  const read = useCallback(async (file: RouteBrowserFile, signal: AbortSignal) => (file.name === 'rlog.zst' ? readDemoLog(signal) : new Uint8Array(await (await fetchDemoAsset(footage[file.name], { signal })).arrayBuffer())), [])
  const logs = useRouteLogLoader(files, read, true)
  const download = async (file: RouteBrowserFile) => {
    setDownloading(file.path)
    setDownloadError('')
    try {
      const blob = await (await fetchDemoAsset(footage[file.name])).blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = routeFileLabel(file.name)
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading('')
    }
  }
  const assetFailure = assetError ? (
    <p role="alert" className="route-error">
      {assetError} <Button onClick={() => setAssetRetry((value) => value + 1)}>Retry</Button>
    </p>
  ) : null
  const choose = () => {
    setRevision((value) => value + 1)
    routeLocation.choose('demo-drive')
  }
  return children({
    selection: selected ? `demo-drive:${revision}` : '',
    selector: (
      <div className="route-selector">
        <div className="device-panel-header route-selector-heading">
          <BackButton label="Back to Home" onClick={onBack} />
          <h1>Routes</h1>
          <RouteStorageIndicator status={{ usedBytes: files.reduce((sum, file) => sum + file.size, 0), reservedBytes: 0, limitBytes: 20_000_000_000, uploadAllowed: true, blocked: false, retentionDays: 30, preserved: [], canManage: true }} />
        </div>
        {assetFailure}
        <SegmentedControl
          value={preservedOnly ? 'preservation' : 'all'}
          onChange={(value) => setPreservedOnly(value === 'preservation')}
          options={[
            { value: 'all', label: 'All routes' },
            { value: 'preservation', label: 'Preserved', icon: <Star size={15} /> },
          ]}
        />
        {deleted ? (
          <p className="route-empty">
            No routes. <Button onClick={() => setDeleted(false)}>Restore route</Button>
          </p>
        ) : !preservedOnly || preservation.ids.includes('demo-drive') ? (
          <section>
            <h3>{formatRouteDay(DEMO_ROUTE_DATE)}</h3>
            <div className="route-selector-list">
              <Button aria-pressed={selected} onClick={choose}>
                <strong>
                  {preservation.ids.includes('demo-drive') ? <Star size={15} className="route-preserved-mark" fill="currentColor" aria-label="Preserved" /> : null}
                  <time dateTime={DEMO_ROUTE_DATE.toISOString()}>{formatTime(DEMO_ROUTE_DATE)}</time>
                  {DEMO_ROUTE_SUMMARY.startLocation ? <RouteTown client={appClient} {...DEMO_ROUTE_SUMMARY.startLocation} /> : null}
                </strong>
                <small>
                  {(DEMO_ROUTE_SUMMARY.distanceMeters! / 1000).toFixed(1)} km · {Math.round(DEMO_ROUTE_SUMMARY.durationSeconds! / 60)} min ·{' '}
                  {Math.round((100 * DEMO_ROUTE_SUMMARY.engagedSeconds!) / DEMO_ROUTE_SUMMARY.durationSeconds!)}% engaged
                </small>
                <ChevronRight className="route-card-chevron" size={17} aria-hidden="true" />
                <RouteTimelineEvents className="route-card-timeline" duration={DEMO_ROUTE_SUMMARY.durationSeconds ?? 60} intervals={DEMO_ROUTE_SUMMARY.events ?? []} />
              </Button>
            </div>
          </section>
        ) : (
          <p className="route-empty">No preserved routes yet. Star a route to keep it here.</p>
        )}
      </div>
    ),
    preview: selected ? (
      <div className="route-viewer-content">
        {assetFailure}
        <div className="route-viewer-heading">
          <BackButton label="Close route preview" onClick={routeLocation.close} />
          <div>
            <h2>{formatRouteDateTime(DEMO_ROUTE_DATE)}</h2>
            {routeLocation.cabana ? dbcName ? <p className="route-dbc-name">{dbcName}.dbc</p> : null : <RouteTrip client={appClient} start={DEMO_ROUTE_SUMMARY.startLocation} end={DEMO_ROUTE_SUMMARY.endLocation} />}
          </div>
          <RouteActions
            owner={owner!}
            routeId="demo-drive"
            clip={routeLocation.clip}
            cabana={routeLocation.cabana}
            canInspect={files.some((file) => file.name === 'rlog.zst')}
            onCabana={routeLocation.setCabana}
            preserved={preservation.ids.includes('demo-drive')}
            onPreserve={() => preservation.toggle('demo-drive')}
            preservationError={preservation.error}
          >
            <IconButton
              label="Delete route"
              className="route-delete-button"
              onClick={() => {
                if (window.confirm('Delete this demo route? You can restore the sample from the route list.')) {
                  setDeleted(true)
                  routeLocation.close()
                }
              }}
            >
              <Trash2 size={19} />
            </IconButton>
          </RouteActions>
        </div>
        <RoutePlayer
          routeId="demo-drive"
          onDbc={setDbcName}
          cabana={routeLocation.cabana ? { files: files.filter((file) => file.name === 'rlog.zst'), cache: logs.cache, loading: !files.length } : undefined}
          demo
          summary={DEMO_ROUTE_SUMMARY}
          loadLog={logs.loadLog}
          selection={selection}
          initialTime={routeLocation.clip.start ?? 0}
          clip={routeLocation.clip}
          onClip={routeLocation.setClip}
          onTime={onTime}
        >
          {(playback) =>
            !routeLocation.cabana ? (
              <RouteDetails {...playback} logs={logs} summary={DEMO_ROUTE_SUMMARY} clip={routeLocation.clip}>
                <RouteFiles
                  embedded
                  cabinRecorded={playback.cabinRecorded}
                  files={files}
                  connected={true}
                  uploadBlocked={uploads ? undefined : 'The installed software does not upload recordings'}
                  busy={downloading}
                  uploading={uploading}
                  queued={queued}
                  uploadProgress={uploadProgress}
                  read={read}
                  onUpload={(requested) => void upload(requested)}
                  onDownload={(file) => void download(file)}
                  onPreview={(file) => setSelection((previous) => ({ name: file.name, segment: 0, revision: (previous?.revision ?? 0) + 1 }))}
                />
                {uploadError || downloadError ? (
                  <p role="alert" className="route-error">
                    {uploadError || downloadError}
                  </p>
                ) : null}
              </RouteDetails>
            ) : null
          }
        </RoutePlayer>
      </div>
    ) : null,
  })
}
