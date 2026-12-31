import { RouteStorageIndicator, storageNotice, useRouteStorage } from './route-storage.tsx'
import { BackButton } from './page-back.tsx'
import { ChevronRight, LoaderCircle, Star } from 'lucide-react'
import { lazy, Suspense, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RouteTimelineEvents } from './route-timeline.tsx'
import { useRouteLocation } from './route-location.ts'
import type { StorageClient } from './storage/client.ts'
import type { RouteState } from './storage/schema.ts'
import type { AppClient } from './app-client.ts'
import { sortRoutes, type AvailableRoute } from './route-list.ts'
import { RouteTown } from './route-town.tsx'
import { formatTime, formatRouteDay } from './time-format.ts'
import { Button, SegmentedControl } from './ui.tsx'
import { useOnline } from './use-online.ts'
import './routes.css'

const RouteViewer = lazy(() => import('./route-viewer.tsx').then((module) => ({ default: module.RouteViewer })))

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
  const [refreshRevision, setRefreshRevision] = useState(0)
  const [client, setClient] = useState<StorageClient>()
  const preservation = useRouteStorage(client, owner, online && (active || !!selectedId))
  const preservedIds = preservedOnly ? (preservation.status?.preserved ?? NO_PRESERVED_ROUTES) : undefined
  const quotaNotice = preservation.status ? storageNotice(preservation.status) : ''
  const [cursor, setCursor] = useState<string>()
  const [hosted, setHosted] = useState<RouteState[]>([])
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const generation = useRef(0)
  const needed = !!owner && (active || !!selectedId)
  useEffect(() => {
    const abort = new AbortController()
    setClient(undefined)
    if (!needed || !online) return
    void import('./storage-client.ts')
      .then(({ storageClient }) => storageClient(appClient, owner, abort.signal))
      .then((value) => {
        if (!abort.signal.aborted) setClient(value)
      })
      .catch((error) => {
        if (!abort.signal.aborted) setErrors([error instanceof Error ? error.message : String(error)])
      })
    return () => abort.abort()
  }, [appClient, owner, needed, online])
  useEffect(
    () => () => {
      generation.current++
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
        setRefreshRevision((value) => value + 1)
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
  const triggerRefresh = useCallback(() => void refresh(), [refresh])
  const handleDeleted = useCallback(async () => {
    await preservation.refresh()
    await refresh()
  }, [preservation, refresh])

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
    <Suspense fallback={<LoaderCircle size={20} className="animate-spin" aria-label="Loading recording" />}>
      <RouteViewer
        key={selectedId}
        owner={owner}
        appClient={appClient}
        client={client}
        selectedId={selectedId}
        initialSummary={selected?.hosted.summary}
        refreshRevision={refreshRevision}
        online={online}
        connected={connected}
        uploads={uploads}
        active={active}
        clip={routeLocation.clip}
        cabana={routeLocation.cabana}
        onClip={routeLocation.setClip}
        onCabana={routeLocation.setCabana}
        onClose={close}
        onRefresh={triggerRefresh}
        onDeleted={handleDeleted}
        quotaNotice={quotaNotice}
        preserved={preservation.status?.preserved.includes(selectedId)}
        canManagePreservation={preservation.status?.canManage}
        onTogglePreservation={() => void preservation.toggle(selectedId)}
        preservationBusy={preservation.busy}
        preservationError={preservation.error}
        preservationLoaded={!!preservation.status}
        listErrors={errors}
      />
    </Suspense>
  ) : null
  return children({ selector, preview, selection: selectedId ? `${selectedId}:${focusRevision}` : '' })
}
