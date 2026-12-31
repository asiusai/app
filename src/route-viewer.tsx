import { useRouteFileReader } from './route-file-reader.ts'
import { RouteDetails } from './route-details.tsx'
import { RouteActions } from './route-actions.tsx'
import { uploadedCanLogs } from './route-can-data.ts'
import { downloadRouteGroup, routeDownloadName } from './route-download.ts'
import { BackButton } from './page-back.tsx'
import { downloadStorageVideo } from './storage-video.ts'
import { Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RouteClip } from './route-location.ts'
import { isPlain, type StorageClient } from './storage/client.ts'
import type { RouteFile, RouteState, RouteSummary } from './storage/schema.ts'
import type { AppClient } from './app-client.ts'
import { RouteFiles, routeFiles, type RouteBrowserFile } from './route-files.tsx'
import { useRouteLogLoader } from './route-log-loader.ts'
import { RoutePlayer, type RouteVideoSelection } from './route-player.tsx'
import { RoutePublication } from './route-publication.tsx'
import { RouteTrip } from './route-town.tsx'
import { formatRouteDateTime } from './time-format.ts'
import { IconButton } from './ui.tsx'

export type RouteViewerProps = {
  owner?: string
  appClient: AppClient
  client?: StorageClient
  selectedId: string
  initialSummary?: RouteSummary
  refreshRevision: number
  online: boolean
  connected: boolean
  uploads: boolean
  active: boolean
  clip: RouteClip
  cabana: boolean
  onClip: (clip: RouteClip) => void
  onCabana: (open: boolean) => void
  onClose: () => void
  onRefresh: () => void
  onDeleted: () => Promise<void>
  quotaNotice: string
  preserved?: boolean
  canManagePreservation?: boolean
  onTogglePreservation?: () => void
  preservationBusy: boolean
  preservationError: string
  preservationLoaded: boolean
  listErrors: string[]
}

export function RouteViewer({
  owner,
  appClient,
  client,
  selectedId,
  initialSummary,
  refreshRevision,
  online,
  connected,
  uploads,
  active,
  clip,
  cabana,
  onClip,
  onCabana,
  onClose,
  onRefresh,
  onDeleted,
  quotaNotice,
  preserved,
  canManagePreservation,
  onTogglePreservation,
  preservationBusy,
  preservationError,
  preservationLoaded,
  listErrors,
}: RouteViewerProps) {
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
  const [viewerErrors, setViewerErrors] = useState<string[]>([])
  const [busy, setBusy] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadNotice, setUploadNotice] = useState('')
  const [videoSelection, setVideoSelection] = useState<RouteVideoSelection>()
  const [dbcName, setDbcName] = useState<string>()
  const downloadAbort = useRef<AbortController | undefined>(undefined)
  const position = useRef(0)
  const onTime = useCallback((time: number) => {
    position.current = time
  }, [])
  useEffect(() => () => downloadAbort.current?.abort(), [])

  const summary = hostedRoute?.summary ?? initialSummary
  const loadedInventoryId = useRef<string>(undefined)
  loadedInventoryId.current = inventory?.routeId
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh reloads summary and inventory independently.
  useEffect(() => {
    const abort = new AbortController()
    if (!online || !client || !owner || !selectedId) return
    if (routeMode.current?.routeId !== selectedId) setSummaryLoading(true)
    if (loadedInventoryId.current !== selectedId) setFilesLoading(true)
    const fail = (error: Error) => {
      if (!abort.signal.aborted) setViewerErrors((previous) => [...new Set([...previous, error.message])])
    }
    void client
      .getRouteState(owner, selectedId)
      .then((route) => {
        if (!abort.signal.aborted) setRouteState((previous) => (JSON.stringify(previous) === JSON.stringify(route) ? previous : route))
      })
      .catch(fail)
      .finally(() => {
        if (!abort.signal.aborted) setSummaryLoading(false)
      })
    void client
      .listRouteFiles(owner, selectedId)
      .then((files) => {
        if (abort.signal.aborted) return
        setInventory((previous) => (previous?.routeId === selectedId && JSON.stringify(previous.files) === JSON.stringify(files) ? previous : { routeId: selectedId, files }))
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
  }, [client, owner, selectedId, refreshRevision, online])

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
  useEffect(() => {
    if (!queued.size || !online || !active) return
    const timer = setInterval(onRefresh, 10000)
    return () => clearInterval(timer)
  }, [queued.size, online, active, onRefresh])

  const upload = async (requested: RouteBrowserFile[]) => {
    if (!owner || !connected || !uploads || uploading) return
    if (quotaNotice || !preservationLoaded) {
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
    onRefresh()
  }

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
      if (!abort.signal.aborted) setViewerErrors([error instanceof Error ? error.message : String(error)])
    } finally {
      if (downloadAbort.current === abort) setBusy('')
    }
  }

  // Stable callbacks keep the memoized file list still while playback time changes.
  const fileActions = useRef({ upload, download })
  fileActions.current = { upload, download }
  const onUpload = useCallback((requested: RouteBrowserFile[]) => void fileActions.current.upload(requested), [])
  const onDownload = useCallback((file: RouteBrowserFile, group?: RouteBrowserFile[]) => void fileActions.current.download(file, group), [])
  const onPreview = useCallback((file: RouteBrowserFile) => setVideoSelection((previous) => ({ name: file.name, segment: file.segment, revision: (previous?.revision ?? 0) + 1 })), [])
  const storageFiles = inventory?.routeId === selectedId ? inventory.files : undefined
  const storage = useMemo(() => (client && owner ? { client, owner, files: storageFiles ?? [] } : undefined), [client, owner, storageFiles])

  const canFiles = useMemo(() => uploadedCanLogs(files), [files])
  const cabanaSource = useMemo(() => (cabana ? { files: canFiles, cache: logs.cache, loading: !client || filesLoading } : undefined), [cabana, canFiles, logs.cache, client, filesLoading])
  const deleteRoute = async () => {
    if (!client || !hostedRoute || !window.confirm('Delete this route and its recordings?')) return
    try {
      await client.deleteRoute(hostedRoute)
      await onDeleted()
    } catch (error) {
      setViewerErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  const errors = useMemo(() => [...new Set([...listErrors, ...viewerErrors])], [listErrors, viewerErrors])

  return (
    <div className="route-viewer-content">
      <div className="route-viewer-heading">
        <BackButton label="Close route preview" onClick={onClose} />
        <div>
          <h2>{summary?.startTime ? formatRouteDateTime(new Date(summary.startTime)) : !summary && (!client || summaryLoading) ? <span className="route-title-skeleton" aria-label="Loading recording date" /> : 'Drive recording'}</h2>
          {cabana ? dbcName ? <p className="route-dbc-name">{dbcName}.dbc</p> : null : <RouteTrip client={appClient} start={summary?.startLocation} end={summary?.endLocation} />}
        </div>
        {owner ? (
          <RouteActions
            key={selectedId}
            owner={owner}
            routeId={selectedId}
            clip={clip}
            cabana={cabana}
            canInspect={canFiles.length > 0}
            onCabana={onCabana}
            preserved={preserved}
            onPreserve={summary?.status !== 'deleted' && canManagePreservation ? onTogglePreservation : undefined}
            preservationBusy={preservationBusy}
            preservationError={preservationError}
          >
            {hostedRoute && client && hostedRoute.summary?.status !== 'deleted' ? <RoutePublication client={client} route={hostedRoute} /> : null}
            {!cabana && hostedRoute && hostedRoute.summary?.status !== 'deleted' ? (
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
            cabana={cabanaSource}
            key={selectedId}
            storage={storage}
            summary={summary}
            filesLoading={!client || filesLoading}
            summaryLoading={!summary && (!client || summaryLoading)}
            {...logs}
            selection={videoSelection}
            initialTime={clip.start ?? 0}
            clip={clip}
            onClip={onClip}
            onTime={onTime}
          >
            {(playback) =>
              !cabana ? (
                <RouteDetails {...playback} logs={logs} summary={summary} summaryLoading={!summary && (!client || summaryLoading)} clip={clip}>
                  <RouteFiles
                    embedded
                    cabinRecorded={playback.cabinRecorded}
                    loading={!client || filesLoading}
                    files={files}
                    connected={connected}
                    uploadBlocked={(!uploads ? 'The installed software does not upload recordings' : '') || quotaNotice || (!preservationLoaded ? 'Loading storage status' : '')}
                    queued={queued}
                    uploadProgress={uploadProgress}
                    busy={busy}
                    uploading={uploading}
                    read={read}
                    onUpload={onUpload}
                    onDownload={onDownload}
                    onPreview={onPreview}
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
  )
}
