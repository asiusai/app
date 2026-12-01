import { Globe, LoaderCircle, Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { StorageClient } from './storage/client.ts'
import type { RouteRecord } from './storage/schema.ts'
import { IconButton } from './ui.tsx'

export function RoutePublication({ client, route }: { client: StorageClient; route: RouteRecord }) {
  const [publication, setPublication] = useState<{ enabled: boolean; fileCount: number; canManage: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void client
      .getRoutePublication(route.owner, route.routeId)
      .then((value) => {
        if (alive) setPublication(value)
      })
      .catch(() => {
        if (alive) setError('Could not load route visibility.')
      })
    return () => {
      alive = false
    }
  }, [client, route.owner, route.routeId])
  const change = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      const files = enabled ? await client.routePublicationKeys(route.owner, route) : []
      await client.setRoutePublication(route.owner, route.routeId, { enabled, files })
      setPublication(await client.getRoutePublication(route.owner, route.routeId))
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const uploaded = route.files.filter((file) => file.uploadedAt).length
  return (
    <>
      <IconButton
        label={publication?.enabled ? 'Make route private' : 'Make route public'}
        aria-pressed={publication?.enabled ?? false}
        aria-busy={busy}
        title={publication && !publication.canManage ? 'Only device owners can change visibility' : publication?.enabled ? 'Public route - make private' : 'Private route - make public'}
        disabled={busy || !publication?.canManage || (!uploaded && !publication.enabled)}
        onClick={() => void change(!publication?.enabled)}
      >
        {busy ? <LoaderCircle size={19} className="animate-spin" /> : publication?.enabled ? <Globe size={19} /> : <Lock size={19} />}
      </IconButton>
      {error ? (
        <p className="route-action-error route-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}
