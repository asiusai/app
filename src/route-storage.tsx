import { useCallback, useEffect, useRef, useState } from 'react'
import { HardDrive } from 'lucide-react'
import type { StorageClient } from './storage/client.ts'
import type { StorageStatus } from './storage/schema.ts'

export const storageLabel = (used: number, limit: number) => `${(used / 1e9).toFixed(1)} / ${limit / 1e9} GB`
export const storageNotice = (status: StorageStatus) =>
  status.blocked
    ? 'Asius blocked new uploads from this device. Your recordings stay available. Contact support@asius.ai.'
    : !status.uploadAllowed
      ? 'Connect over Bluetooth and enable Asius services in the app to upload recordings.'
      : status.usedBytes + status.reservedBytes >= status.limitBytes
        ? 'Your storage is full. Delete old routes or stop preserving routes to allow automatic deletion after 30 days.'
        : ''

export function RouteStorageIndicator({ status }: { status?: StorageStatus }) {
  if (!status) return null
  const total = status.usedBytes + status.reservedBytes
  const label = storageLabel(status.usedBytes, status.limitBytes)
  const reservation = status.reservedBytes ? `${(status.reservedBytes / 1e6).toFixed(1)} MB reserved for uploads. ` : ''
  return (
    <div
      className="route-storage"
      data-full={total >= status.limitBytes}
      role="meter"
      aria-label="Storage used and reserved"
      aria-valuemin={0}
      aria-valuemax={status.limitBytes}
      aria-valuenow={Math.min(total, status.limitBytes)}
      aria-valuetext={`${label}. ${reservation}`.trim()}
      title={`Storage: ${label}. ${reservation}Unpreserved routes are deleted after 30 days.`}
    >
      <HardDrive size={15} aria-hidden="true" />
      <span>
        <span className="route-storage-used">{(status.usedBytes / 1e9).toFixed(1)}</span> / {status.limitBytes / 1e9} GB
      </span>
    </div>
  )
}

export function useRouteStorage(client: StorageClient | undefined, owner: string | undefined, active: boolean) {
  const [status, setStatus] = useState<StorageStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const revision = useRef(0)
  const saving = useRef(false)
  const refresh = useCallback(async () => {
    if (!client || !owner || !active || saving.current) return
    const current = ++revision.current
    try {
      const next = await client.getStorageStatus(owner)
      if (current !== revision.current) return
      setStatus((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
      setError('')
    } catch (reason) {
      if (current === revision.current) setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [client, owner, active])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 30_000)
    const focus = () => void refresh()
    window.addEventListener('focus', focus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', focus)
      revision.current++
    }
  }, [refresh])
  const toggle = async (routeId: string) => {
    if (!client || !owner || !status?.canManage || saving.current) return
    saving.current = true
    revision.current++
    setBusy(true)
    try {
      const result = await client.setRoutePreserved(owner, routeId, !status.preserved.includes(routeId))
      revision.current++
      setStatus((previous) =>
        previous
          ? {
              ...previous,
              preserved: result.preserved ? [...new Set([...previous.preserved, routeId])] : previous.preserved.filter((id) => id !== routeId),
            }
          : previous,
      )
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  return { status, error, busy, refresh, toggle }
}
