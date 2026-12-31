import { useRouteFileReader } from './route-file-reader.ts'
import { RouteDetails } from './route-details.tsx'
import { RouteActions } from './route-actions.tsx'
import { RouteStorageIndicator, storageNotice, useRouteStorage } from './route-storage.tsx'
import { uploadedCanLogs } from './route-can-data.ts'
import { downloadRouteGroup, routeDownloadName } from './route-download.ts'
import { BackButton } from './page-back.tsx'
import { storageClient } from './storage-client.ts'
import { downloadStorageVideo } from './storage-video.ts'
import { ChevronRight, Star, Trash2 } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RouteTimelineEvents } from './route-timeline.tsx'
import { useRouteLocation } from './route-location.ts'
import { StorageClient, isPlain } from './storage/client.ts'
import type { RouteFile, RouteState } from './storage/schema.ts'
import type { AppClient } from './app-client.ts'
import { RouteFiles, routeFiles, type RouteBrowserFile } from './route-files.tsx'
import { useRouteLogLoader } from './route-log-loader.ts'
import { RoutePlayer, type RouteVideoSelection } from './route-player.tsx'
import { RoutePublication } from './route-publication.tsx'
import { sortRoutes, type AvailableRoute } from './route-list.ts'
import { RouteTown, RouteTrip } from './route-town.tsx'
import { formatTime, formatRouteDateTime, formatRouteDay } from './time-format.ts'
import { Button, IconButton, SegmentedControl } from './ui.tsx'
import { useOnline } from './use-online.ts'
import './routes.css'

export type RouteWorkspace = { selector: ReactNode; preview: ReactNode; selection: string }
export type RoutesProps = {
  owner?: string
  appClient: AppClient
  connected: boolean
  /** The installed program uploads recordings on request. */
  uploads: boolean
  active: boolean
  onBack: () => void
  children: (workspace: RouteWorkspace) => ReactNode
}
export const Routes = (props: RoutesProps) => <RecordedRoutes key={props.owner} {...props} />
const NO_PRESERVED_ROUTES: string[] = []
// Cards show the drive time from the summary. The upload time stands in until the summary has one.
const startedAt = (route: AvailableRoute) => route.hosted.summary?.startTime || route.createdAt

const RecordedRoutes = ({ owner, appClient, connected, uploads, active, onBack, children }: RoutesProps) => {
  const online = useOnline()
  const routeLocation = useRouteLocation(owner ?? '')
  const selectedId = routeLocation.id
  const [preservedOnly, setPreservedOnly] = useState(false)
  const [focusRevision, setFocusRevision] = useState(0)
  const [client, setClient] = useState<StorageClient>()
  const preservation = useRouteStorage(client, owner, online && (active || !!selectedId))
  const preservedIds = preservedOnly ? (preservation.status?.preserved ?? NO_PRESERVED_ROUTES) : undefined
  const quotaNotice = preservation.status ? storageNotice(preservation.status) : ''
  const [cursor, setCursor] = useState<string>()
  const [hosted, setHosted] = useState<RouteState[]>([])
  const [routeState, setRouteState] = useState<RouteState>()
  const [inventory, setInventory] = useState<{ routeId: string; files: RouteFile[] }>()
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [filesLoading, setFilesLoading] = useState(true)
  // Reads check the loaded route mode without resetting the log cache when the summary arrives.
  const routeMode = useRef(routeState)
  routeMode.current = routeState
  const hostedRoute = useMemo(() => (routeState?.routeId === selectedId ? { ...routeState, files: inventory?.routeId === selectedId ? inventory.files : [] } : undefined), [routeState, inventory, selectedId])
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({})
  const [queued, setQueued] = useState(new Set<string>())
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadNotice, setUploadNotice] = useState('')
  const [videoSelection, setVideoSelection] = useState<RouteVideoSelection>()
  const [dbcName, setDbcName] = useState<string>()
  const generation = useRef(0)
  const downloadAbort = useRef<AbortController | undefined>(undefined)
  const position = useRef(0)
  const onTime = useCallback((time: number) => {
    position.current = time
  }, [])
  const needed = !!owner && (active || !!selectedId)
  useEffect(() => {
    const abort = new AbortController()
    setClient(undefined)
    if (!needed || !online) return
    void storageClient(appClient, owner, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setClient(value)
      })
      .catch((error) => {
        if (!abort.signal.aborted) {
          setErrors([error instanceof Error ? error.message : String(error)])
          setSummaryLoading(false)
          setFilesLoading(false)
        }
      })
    return () => abort.abort()
  }, [appClient, owner, needed, online])
  useEffect(
    () => () => {
      generation.current++
      downloadAbort.current?.abort()
    },
    [],
  )
  const cursorRef = useRef<string>(undefined)
  cursorRef.current = cursor
  const refresh = useCallback(
    async (more = false) => {
      if (!client || !owner || !needed) return
      const current = ++generation.current
      if (!online) {
        setLoading(false)
        setErrors([])
        return
      }
      setLoading(true)
      setErrors([])
      try {
        if (preservedIds) {
          const routes: RouteState[] = []
          const failed: string[] = []
          for (let offset = 0; offset < preservedIds.length; offset += 5) {
            const ids = preservedIds.slice(offset, offset + 5)
            const results = await Promise.allSettled(ids.map((id) => client.getRouteState(owner, id)))
            if (current !== generation.current) return
            results.forEach((result, index) => {
              if (result.status === 'fulfilled') routes.push(result.value)
              else failed.push(`Could not load preserved route ${ids[index]}.`)
            })
          }
          setHosted(routes)
          setCursor(undefined)
          setErrors(failed)
        } else {
          const result = await client.listRoutes(owner, more ? cursorRef.current : undefined)
          if (current !== generation.current) return
          setHosted((previous) => (more ? [...previous, ...result.routes] : result.routes))
          setCursor(result.cursor ?? undefined)
        }
      } catch (error) {
        if (current !== generation.current) return
        setErrors([error instanceof Error ? error.message : String(error)])
      }
      setLoading(false)
    },
    [client, owner, needed, online, preservedIds],
  )
  useEffect(() => {
    void refresh()
  }, [refresh])
  const routes = useMemo(() => sortRoutes(preservedIds ? hosted.filter((route) => preservedIds.includes(route.routeId)) : hosted), [hosted, preservedIds])
  const selected = routes.find((route) => route.routeId === selectedId)
  const storageId = selectedId
  const summary = hostedRoute?.summary ?? selected?.hosted.summary
  const loadedInventoryId = useRef<string>(undefined)
  loadedInventoryId.current = inventory?.routeId
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh reloads summary and inventory independently.
  useEffect(() => {
    const abort = new AbortController()
    if (!online || !client || !owner || !storageId) return
    if (routeMode.current?.routeId !== storageId) setSummaryLoading(true)
    if (loadedInventoryId.current !== storageId) setFilesLoading(true)
    const fail = (error: Error) => {
      if (!abort.signal.aborted) setErrors((previous) => [...new Set([...previous, error.message])])
    }
    void client
      .getRouteState(owner, storageId)
      .then((route) => {
        if (!abort.signal.aborted) setRouteState((previous) => (JSON.stringify(previous) === JSON.stringify(route) ? previous : route))
      })
      .catch(fail)
      .finally(() => {
        if (!abort.signal.aborted) setSummaryLoading(false)
      })
    void client
      .listRouteFiles(owner, storageId)
      .then((files) => {
        if (abort.signal.aborted) return
        setInventory((previous) => (previous?.routeId === storageId && JSON.stringify(previous.files) === JSON.stringify(files) ? previous : { routeId: storageId, files }))
        const uploaded = new Set(files.filter((file) => file.uploadedAt).map((file) => file.path))
        setQueued((previous) => {
          const remaining = new Set([...previous].filter((path) => !uploaded.has(path)))
          return remaining.size === previous.size ? previous : remaining
        })
      })
      .catch(fail)
      .finally(() => {
        if (!abort.signal.aborted) setFilesLoading(false)
      })
    return () => abort.abort()
  }, [client, owner, storageId, hosted, online])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Route changes clear transient viewer actions.
  useEffect(() => {
    setRouteState(undefined)
    setInventory(undefined)
    setQueued(new Set())
    setUploadProgress({})
    setVideoSelection(undefined)
    setUploadNotice('')
    position.current = 0
    downloadAbort.current?.abort()
  }, [selectedId])
  const files = useMemo(() => routeFiles(inventory?.routeId === selectedId ? inventory.files : undefined, selectedId), [inventory, selectedId])
  const read = useRouteFileReader(
    useCallback(
      async (file: RouteBrowserFile, signal: AbortSignal) => {
        signal.throwIfAborted()
        if (!online) throw new Error('Connect to Wi-Fi to play video or download recordings.')
        if (file.storage?.uploadedAt && client && owner) {
          const route = routeMode.current
          if (route?.routeId === file.path.split('/')[1] && isPlain(file.storage) !== isPlain(route)) throw new Error('Recording encryption does not match the route.')
          const bytes = await client.downloadBytes({ owner, path: file.path, signal, checksumSha256: file.storage.checksumSha256, encryption: file.storage.encryption })
          signal.throwIfAborted()
          return bytes
        }
        throw new Error('Upload this file to preview it.')
      },
      [client, owner, online],
    ),
  )
  const logs = useRouteLogLoader(online ? files : [], read)
  useEffect(() => {
    if (!queued.size || !connected || !uploads || !owner || !active) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = (await appClient.callMethod(owner, 'getRouteUploadProgress', {})) as { path: string; sent: number; total: number; error?: string } | null
        if (!stopped && value?.error && (!value.path || queued.has(value.path))) setUploadNotice(value.error)
        if (!stopped && value && value.total > 0 && queued.has(value.path)) setUploadProgress((previous) => ({ ...previous, [value.path]: Math.min(1, value.sent / value.total) }))
      } catch {
        /* File inventory remains authoritative when the device disconnects. */
      }
      if (!stopped) timer = setTimeout(poll, 1000)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [queued, connected, uploads, owner, active, appClient])
  const upload = async (requested: RouteBrowserFile[]) => {
    if (!owner || !connected || !uploads || uploading) return
    if (quotaNotice || !preservation.status) {
      setUploadNotice(quotaNotice || 'Wait for storage status before uploading.')
      return
    }
    setUploading(true)
    setUploadNotice('')
    const failed: string[] = []
    const queuedPaths: string[] = []
    const toDevicePath = (file: RouteBrowserFile) => file.path.replace(/^recordings\/([^/]+)\/files\/(\d+)\//, '$1--$2/')
    // Batch up to 256 files in one RPC round-trip; fall back per file if one segment is missing or locked.
    for (let offset = 0; offset < requested.length; offset += 256) {
      const batch = requested.slice(offset, offset + 256)
      try {
        await appClient.callMethod(owner, 'requestRouteUpload', { paths: batch.map(toDevicePath) })
        for (const file of batch) queuedPaths.push(file.path)
      } catch (batchError) {
        if (batch.length === 1) {
          const file = batch[0]
          failed.push(`${file.name} (segment ${file.segment}): ${batchError instanceof Error ? batchError.message : String(batchError)}`)
          continue
        }
        for (const file of batch) {
          try {
            await appClient.callMethod(owner, 'requestRouteUpload', { paths: [toDevicePath(file)] })
            queuedPaths.push(file.path)
          } catch (error) {
            failed.push(`${file.name} (segment ${file.segment}): ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    }
    if (queuedPaths.length) {
      setQueued((previous) => {
        const next = new Set(previous)
        for (const path of queuedPaths) next.add(path)
        return next
      })
    }
    setUploadNotice(failed.join('; '))
    setUploading(false)
    void refresh()
  }
  useEffect(() => {
    if (!queued.size || !online || !active) return
    const timer = setInterval(() => void refresh(), 10000)
    return () => clearInterval(timer)
  }, [queued.size, online, active, refresh])
  const download = async (file: RouteBrowserFile, group?: RouteBrowserFile[]) => {
    downloadAbort.current?.abort()
    const abort = new AbortController()
    downloadAbort.current = abort
    setBusy(group ? `all:${file.name}` : file.path)
    try {
      const load = async (file: RouteBrowserFile) =>
        file.name.endsWith('.mp4') && file.storage && client && owner ? await downloadStorageVideo(client, owner, file.storage, abort.signal) : new Blob([(await read(file, abort.signal)) as BlobPart])
      const blob = group ? await downloadRouteGroup(group, load, abort.signal) : await load(file)
      abort.signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = routeDownloadName(file, !!group)
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      if (!abort.signal.aborted) setErrors([error instanceof Error ? error.message : String(error)])
    } finally {
      if (downloadAbort.current === abort) setBusy('')
    }
  }
  const canFiles = useMemo(() => uploadedCanLogs(files), [files])
  const close = routeLocation.close
  const choose = (route: string) => {
    setFocusRevision((value) => value + 1)
    routeLocation.choose(route)
  }
  const groups = useMemo(() => {
    const grouped: { day: string; entries: AvailableRoute[] }[] = []
    const today = new Date()
    for (const route of routes) {
      const day = startedAt(route) ? formatRouteDay(new Date(startedAt(route)), today) : 'Time unavailable'
      if (grouped.at(-1)?.day === day) grouped.at(-1)!.entries.push(route)
      else grouped.push({ day, entries: [route] })
    }
    return grouped
  }, [routes])
  const deleteRoute = async () => {
    if (!client || !hostedRoute || !window.confirm('Delete this route and its recordings?')) return
    try {
      await client.deleteRoute(hostedRoute)
      await preservation.refresh()
      await refresh()
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }
  const selector = (
    <div className="route-selector">
      <div className="device-panel-header route-selector-heading">
        <BackButton label="Back to Home" onClick={onBack} />
        <h1>Routes</h1>
        <RouteStorageIndicator status={preservation.status} />
      </div>
      {quotaNotice ? (
        <p className="route-notice" role="status">
          {quotaNotice}
        </p>
      ) : null}
      {preservation.error && !errors.includes(preservation.error) ? (
        <p className="route-error" role="alert">
          {preservation.error}
        </p>
      ) : null}
      <SegmentedControl
        value={preservedOnly ? 'preservation' : 'all'}
        onChange={(value) => setPreservedOnly(value === 'preservation')}
        options={[
          { value: 'all', label: 'All routes' },
          { value: 'preservation', label: 'Preserved', icon: <Star size={15} /> },
        ]}
      />
      {groups.map(({ day, entries }) => (
        <section key={day}>
          <h3>{day}</h3>
          <div className="route-selector-list">
            {entries.map((route) => (
              <Button key={route.routeId} aria-pressed={selectedId === route.routeId} onClick={() => choose(route.routeId)}>
                <strong>
                  {preservation.status?.preserved.includes(route.routeId) ? <Star size={15} className="route-preserved-mark" fill="currentColor" aria-label="Preserved" /> : null}
                  <time dateTime={startedAt(route) ? new Date(startedAt(route)).toISOString() : undefined}>{startedAt(route) ? formatTime(new Date(startedAt(route))) : 'Time unavailable'}</time>
                  {route.hosted.summary?.status !== 'deleted' && route.hosted.summary?.startLocation ? <RouteTown client={appClient} {...route.hosted.summary.startLocation} /> : null}
                </strong>
                {route.hosted.summary?.status === 'deleted' ? <small>Deleted route</small> : route.hosted.summary?.status === 'unfinished' ? <small>Unfinished</small> : null}
                {route.hosted.summary?.status !== 'deleted' && route.hosted.summary ? (
                  <small>
                    {route.hosted.summary.distanceMeters == null ? '-' : `${(route.hosted.summary.distanceMeters / 1000).toFixed(1)} km`} ·{' '}
                    {route.hosted.summary.durationSeconds == null ? '-' : `${Math.round(route.hosted.summary.durationSeconds / 60)} min`} ·{' '}
                    {route.hosted.summary.engagedSeconds == null || !route.hosted.summary.durationSeconds ? '-' : `${Math.round((100 * route.hosted.summary.engagedSeconds) / route.hosted.summary.durationSeconds)}% engaged`}
                  </small>
                ) : null}
                <ChevronRight className="route-card-chevron" size={17} aria-hidden="true" />
                {route.hosted.summary?.status !== 'deleted' ? <RouteTimelineEvents className="route-card-timeline" duration={route.hosted.summary?.durationSeconds ?? 0} intervals={route.hosted.summary?.events ?? []} /> : null}
              </Button>
            ))}
          </div>
        </section>
      ))}
      {cursor && !preservedOnly ? (
        <Button disabled={loading} onClick={() => void refresh(true)}>
          Load more
        </Button>
      ) : null}
      {!online ? (
        <p className="route-notice">Connect to Wi-Fi to view recordings. Device controls and status work over Bluetooth.</p>
      ) : !routes.length && !errors.length && !(preservedOnly && preservation.error) ? (
        <p className="route-empty">{loading || (preservedOnly && !preservation.status && !preservation.error) ? 'Loading routes…' : preservedOnly ? 'No preserved routes yet. Star a route to keep it here.' : 'No routes yet.'}</p>
      ) : null}
      {!selectedId
        ? errors.map((error) => (
            <p className="route-error" role="alert" key={error}>
              {error}
            </p>
          ))
        : null}
    </div>
  )
  const preview = selectedId ? (
    <div className="route-viewer-content" key={selectedId}>
      <div className="route-viewer-heading">
        <BackButton label="Close route preview" onClick={close} />
        <div>
          <h2>{summary?.startTime ? formatRouteDateTime(new Date(summary.startTime)) : !summary && (!client || summaryLoading) ? <span className="route-title-skeleton" aria-label="Loading recording date" /> : 'Drive recording'}</h2>
          {routeLocation.cabana ? dbcName ? <p className="route-dbc-name">{dbcName}.dbc</p> : null : <RouteTrip client={appClient} start={summary?.startLocation} end={summary?.endLocation} />}
        </div>
        {owner ? (
          <RouteActions
            key={selectedId}
            owner={owner}
            routeId={selectedId}
            clip={routeLocation.clip}
            cabana={routeLocation.cabana}
            canInspect={canFiles.length > 0}
            onCabana={routeLocation.setCabana}
            preserved={preservation.status?.preserved.includes(selectedId)}
            onPreserve={summary?.status !== 'deleted' && preservation.status?.canManage ? () => void preservation.toggle(selectedId) : undefined}
            preservationBusy={preservation.busy}
            preservationError={preservation.error}
          >
            {hostedRoute && client && hostedRoute.summary?.status !== 'deleted' ? <RoutePublication client={client} route={hostedRoute} /> : null}
            {!routeLocation.cabana && hostedRoute && hostedRoute.summary?.status !== 'deleted' ? (
              <IconButton label="Delete route" className="route-delete-button" onClick={() => void deleteRoute()}>
                <Trash2 size={19} />
              </IconButton>
            ) : null}
          </RouteActions>
        ) : null}
      </div>
      {quotaNotice ? (
        <p className="route-notice" role="status">
          {quotaNotice}
        </p>
      ) : null}
      {summary?.status === 'deleted' ? (
        <p className="route-notice">This route was deleted.</p>
      ) : !online ? (
        <p className="route-notice">Connect to Wi-Fi to play video or download recordings.</p>
      ) : (
        <>
          <RoutePlayer
            routeId={selectedId}
            onDbc={setDbcName}
            cabana={routeLocation.cabana ? { files: canFiles, cache: logs.cache, loading: !client || filesLoading } : undefined}
            key={selectedId}
            storage={client && owner ? { client, owner, files: inventory?.routeId === selectedId ? inventory.files : [] } : undefined}
            summary={summary}
            filesLoading={!client || filesLoading}
            summaryLoading={!summary && (!client || summaryLoading)}
            {...logs}
            selection={videoSelection}
            initialTime={routeLocation.clip.start ?? 0}
            clip={routeLocation.clip}
            onClip={routeLocation.setClip}
            onTime={onTime}
          >
            {(playback) =>
              !routeLocation.cabana ? (
                <RouteDetails {...playback} logs={logs} summary={summary} summaryLoading={!summary && (!client || summaryLoading)} clip={routeLocation.clip}>
                  <RouteFiles
                    embedded
                    cabinRecorded={playback.cabinRecorded}
                    loading={!client || filesLoading}
                    files={files}
                    connected={connected}
                    uploadBlocked={(!uploads ? 'The installed software does not upload recordings' : '') || quotaNotice || (!preservation.status ? 'Loading storage status' : '')}
                    queued={queued}
                    uploadProgress={uploadProgress}
                    busy={busy}
                    uploading={uploading}
                    read={read}
                    onUpload={(files) => void upload(files)}
                    onDownload={(file, group) => void download(file, group)}
                    onPreview={(file) => {
                      setVideoSelection((previous) => ({ name: file.name, segment: file.segment, revision: (previous?.revision ?? 0) + 1 }))
                    }}
                  />
                </RouteDetails>
              ) : null
            }
          </RoutePlayer>
          {uploadNotice ? (
            <p className="route-notice" role="status">
              {uploadNotice}
            </p>
          ) : null}
        </>
      )}
      {errors.map((error) => (
        <p key={error} role="alert" className="route-error">
          {error}
        </p>
      ))}
    </div>
  ) : null
  return children({ selector, preview, selection: selectedId ? `${selectedId}:${focusRevision}` : '' })
}
