import type { AppClient } from './app-client.ts'
import { useRouteFileReader } from './route-file-reader.ts'
import { RouteDetails } from './route-details.tsx'
import { RouteActions } from './route-actions.tsx'
import { uploadedCanLogs } from './route-can-data.ts'
import { downloadRouteGroup, routeDownloadName } from './route-download.ts'
import { RouteTrip } from './route-town.tsx'
import { Link } from 'react-router'
import './page-layout.css'
import { downloadStorageVideo } from './storage-video.ts'
import { useRouteLocation } from './route-location.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PublishedRouteClient } from './storage/published-route.ts'
import { RouteFiles, routeFiles, type RouteBrowserFile } from './route-files.tsx'
import { useRouteLogLoader } from './route-log-loader.ts'
import { RoutePlayer, type RouteVideoSelection } from './route-player.tsx'
import './routes.css'
import { formatRouteDateTime } from './time-format.ts'
import { deviceStorageOrigin } from './storage/storage-home.ts'

const noUpload = () => {}

export function PublicRoute({ appClient, owner, routeId }: { appClient: AppClient; owner: string; routeId: string }) {
  const routeLocation = useRouteLocation(owner)
  const initialTime = routeLocation.clip.start ?? 0
  const [client, setClient] = useState<PublishedRouteClient>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [selection, setSelection] = useState<RouteVideoSelection>()
  const [dbcName, setDbcName] = useState<string>()
  const position = useRef(initialTime)
  const lifetime = useMemo(() => new AbortController(), [])
  useEffect(() => () => lifetime.abort(), [lifetime])
  useEffect(() => {
    const abort = new AbortController()
    void deviceStorageOrigin(owner, abort.signal)
      .then((origin) => PublishedRouteClient.load(origin, owner, routeId, abort.signal))
      .then(setClient)
      .catch((error) => {
        if (!abort.signal.aborted) setError(error.message)
      })
    return () => abort.abort()
  }, [owner, routeId])
  const files = useMemo(() => routeFiles(client?.route.files), [client])
  const read = useRouteFileReader(
    useCallback(
      async (file: RouteBrowserFile, signal: AbortSignal) => {
        if (!client) throw new Error('Route is still loading')
        return client.downloadBytes(file.path, signal)
      },
      [client],
    ),
  )
  const logs = useRouteLogLoader(files, read)
  const canFiles = useMemo(() => uploadedCanLogs(files), [files])
  const download = async (file: RouteBrowserFile, group?: RouteBrowserFile[]) => {
    setBusy(group ? `all:${file.name}` : file.path)
    try {
      const load = async (file: RouteBrowserFile) =>
        file.name.endsWith('.mp4') && file.storage && client ? await downloadStorageVideo(client, owner, file.storage, lifetime.signal) : new Blob([(await read(file, lifetime.signal)) as BlobPart])
      const blob = group ? await downloadRouteGroup(group, load, lifetime.signal) : await load(file)
      lifetime.signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = routeDownloadName(file, !!group)
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      if (!lifetime.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }
  const onTime = useCallback((time: number) => {
    position.current = time
  }, [])
  // Stable callbacks keep the memoized file list still while playback time changes.
  const downloadAction = useRef(download)
  downloadAction.current = download
  const onDownload = useCallback((file: RouteBrowserFile, group?: RouteBrowserFile[]) => void downloadAction.current(file, group), [])
  const onPreview = useCallback((file: RouteBrowserFile) => setSelection((previous) => ({ name: file.name, segment: file.segment, revision: (previous?.revision ?? 0) + 1 })), [])
  const storage = useMemo(() => (client ? { client, owner, files: client.route.files } : undefined), [client, owner])
  const cabanaSource = useMemo(() => (routeLocation.cabana ? { files: canFiles, cache: logs.cache, loading: !client && !error } : undefined), [routeLocation.cabana, canFiles, logs.cache, client, error])
  return (
    <main className="public-route-page">
      <div className="route-viewer-content">
        <div className="route-viewer-heading">
          <Link to="/" className="page-back" aria-label="Asius home" title="Asius home">
            <img src="/asius-logo.svg" alt="" className="size-8 -translate-y-0.5 brightness-0 invert" />
          </Link>
          <div>
            <h2>{client?.route.createdAt ? formatRouteDateTime(new Date(client.route.createdAt)) : !client && !error ? <span className="route-title-skeleton" aria-label="Loading recording date" /> : 'Drive recording'}</h2>
            {routeLocation.cabana ? dbcName ? <p className="route-dbc-name">{dbcName}.dbc</p> : null : <RouteTrip client={appClient} start={client?.route.summary?.startLocation} end={client?.route.summary?.endLocation} />}
          </div>
          <RouteActions key={routeId} owner={owner} routeId={routeId} clip={routeLocation.clip} cabana={routeLocation.cabana} canInspect={canFiles.length > 0} onCabana={routeLocation.setCabana} />
        </div>
        <RoutePlayer
          routeId={routeId}
          onDbc={setDbcName}
          cabana={cabanaSource}
          summary={client?.route.summary}
          summaryLoading={!client && !error}
          filesLoading={!client && !error}
          storage={storage}
          {...logs}
          initialTime={initialTime}
          clip={routeLocation.clip}
          onClip={routeLocation.setClip}
          selection={selection}
          onTime={onTime}
        >
          {(playback) =>
            !routeLocation.cabana ? (
              <RouteDetails {...playback} logs={logs} summary={client?.route.summary} summaryLoading={!client && !error} clip={routeLocation.clip}>
                <RouteFiles
                  embedded
                  cabinRecorded={playback.cabinRecorded}
                  loading={!client && !error}
                  files={files}
                  connected={false}
                  uploading={false}
                  busy={busy}
                  read={read}
                  onUpload={noUpload}
                  onDownload={onDownload}
                  onPreview={onPreview}
                />
              </RouteDetails>
            ) : null
          }
        </RoutePlayer>
        {!client && error ? <p className="route-notice">Private routes require access to the device. Open this link in an already paired app, or ask the owner to share access.</p> : null}
        {error ? (
          <p role="alert" className="route-error">
            {error}
          </p>
        ) : null}
      </div>
    </main>
  )
}
