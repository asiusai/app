import { Clock } from 'lucide-react'
import type { PeerPermissions } from './device-methods.ts'
import { Select, ToggleRow } from './ui.tsx'

export type ExpiryPreset = 'never' | '1h' | '24h' | '7d' | '30d' | '90d' | '1y'

export const EXPIRY_OPTIONS: readonly { value: ExpiryPreset; label: string; seconds: number | null }[] = [
  { value: 'never', label: 'Never', seconds: null },
  { value: '1h', label: '1 hour', seconds: 3600 },
  { value: '24h', label: '1 day', seconds: 86400 },
  { value: '7d', label: '7 days', seconds: 7 * 86400 },
  { value: '30d', label: '30 days', seconds: 30 * 86400 },
  { value: '90d', label: '90 days', seconds: 90 * 86400 },
  { value: '1y', label: '1 year', seconds: 365 * 86400 },
]

export function expiryTimestamp(preset: ExpiryPreset, nowMs = Date.now()): number | null {
  const option = EXPIRY_OPTIONS.find((item) => item.value === preset)
  if (!option || option.seconds === null) return null
  return Math.floor(nowMs / 1000) + option.seconds
}

export function formatExpiry(expiresAt?: number | null, nowMs = Date.now()): string | null {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) return null
  const remaining = expiresAt - Math.floor(nowMs / 1000)
  if (remaining <= 0) return 'Expired'
  if (remaining < 3600) return `Expires in ${Math.max(1, Math.ceil(remaining / 60))} min`
  if (remaining < 48 * 3600) return `Expires in ${Math.ceil(remaining / 3600)} h`
  const date = new Date(expiresAt * 1000)
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear()
  const formatted = date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  return `Expires ${formatted}`
}

export function ExpirySelect({
  value,
  onChange,
  disabled,
  currentLabel,
  compact,
  ariaLabel = 'Access expiry',
}: {
  value: ExpiryPreset | 'current'
  onChange: (next: ExpiryPreset) => void
  disabled?: boolean
  currentLabel?: string | null
  compact?: boolean
  ariaLabel?: string
}) {
  const options: { value: ExpiryPreset | 'current'; label: string }[] = [
    ...(currentLabel ? [{ value: 'current' as const, label: currentLabel }] : []),
    ...EXPIRY_OPTIONS.map((option) => ({
      value: option.value,
      label: currentLabel && option.value !== 'never' ? `${option.label} from now` : option.label,
    })),
  ]
  return (
    <Select
      ariaLabel={ariaLabel}
      className={compact ? 'app-row-select' : undefined}
      value={value}
      disabled={disabled}
      onChange={(next) => {
        if (next !== 'current') onChange(next)
      }}
      options={options}
    />
  )
}

export function normalizePermissions(value: PeerPermissions): PeerPermissions {
  if (value.write) return { storage: true, read: true, write: true }
  return { storage: value.storage, read: value.read, write: false }
}

export function isStorageOnlyPeer(peer?: { permissions?: PeerPermissions }): boolean {
  return !!peer?.permissions && !peer.permissions.read && !peer.permissions.write
}

export function hasWritePermission(peer?: { permissions?: PeerPermissions }): boolean {
  return !!peer && (peer.permissions ? peer.permissions.write : true)
}

export function togglePermission(current: PeerPermissions, key: keyof PeerPermissions, enabled: boolean): PeerPermissions | undefined {
  let next: PeerPermissions
  if (key === 'write') {
    next = enabled ? { storage: true, read: true, write: true } : { storage: current.storage, read: current.read, write: false }
  } else if (current.write) {
    return undefined
  } else if (key === 'read') {
    next = { storage: current.storage, read: enabled, write: false }
  } else {
    next = { storage: enabled, read: current.read, write: false }
  }
  if (!next.storage && !next.read && !next.write) return undefined
  return next
}

export function permissionsSummary(permissions: PeerPermissions): string {
  if (permissions.write) return 'Full control'
  const parts: string[] = []
  if (permissions.read) parts.push('View & navigate')
  if (permissions.storage) parts.push('Recordings')
  return parts.join(' + ') || 'No access'
}

export function permissionsDescription(permissions: PeerPermissions): string {
  if (permissions.write) return 'Settings, files, and terminal.'
  const items: string[] = []
  if (permissions.read) items.push('live cameras and navigation')
  if (permissions.storage) items.push('uploaded drives and logs')
  if (!items.length) return 'Select at least one permission.'
  const text = items.join(', ')
  return `${text[0].toUpperCase()}${text.slice(1)}.`
}

export function PermissionBadges({ permissions, expiresAt }: { permissions: PeerPermissions; expiresAt?: number | null }) {
  const expiryText = formatExpiry(expiresAt)
  const expired = expiryText === 'Expired'
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5">
      {permissions.write ? (
        <span className="app-badge is-ok">Full control</span>
      ) : (
        <>
          {permissions.read ? <span className="app-badge">View &amp; navigate</span> : null}
          {permissions.storage ? <span className="app-badge">Recordings</span> : null}
        </>
      )}
      {expiryText ? (
        <span className={`app-badge ${expired ? 'is-error' : 'is-warning'}`}>
          <Clock size={11} aria-hidden="true" />
          {expiryText}
        </span>
      ) : null}
    </span>
  )
}

export function PermissionsPicker({
  value,
  onChange,
  disabled,
  variant = 'card',
  expiry,
  onExpiryChange,
  expiryCurrentLabel,
  expiryAriaLabel,
}: {
  value: PeerPermissions
  onChange: (next: PeerPermissions) => void
  disabled?: boolean
  variant?: 'card' | 'inset' | 'plain'
  expiry?: ExpiryPreset | 'current'
  onExpiryChange?: (next: ExpiryPreset) => void
  expiryCurrentLabel?: string | null
  expiryAriaLabel?: string
}) {
  const normalized = normalizePermissions(value)
  const apply = (key: keyof PeerPermissions, enabled: boolean) => {
    const next = togglePermission(normalized, key, enabled)
    if (next) onChange(next)
  }
  const fullControl = normalized.write
  const storageLocked = !disabled && !fullControl && normalized.storage && !normalized.read
  const readLocked = !disabled && !fullControl && normalized.read && !normalized.storage
  const listClass = variant === 'plain' ? 'app-list is-plain' : variant === 'inset' ? 'app-list is-inset' : 'app-list'
  return (
    <div className={listClass}>
      <ToggleRow
        label="Recordings"
        checked={normalized.storage}
        disabled={disabled || fullControl}
        locked={storageLocked}
        onChange={(checked) => apply('storage', checked)}
      />
      <ToggleRow
        label="View & navigate"
        checked={normalized.read}
        disabled={disabled || fullControl}
        locked={readLocked}
        onChange={(checked) => apply('read', checked)}
      />
      <ToggleRow
        label="Full control"
        checked={normalized.write}
        disabled={disabled}
        onChange={(checked) => apply('write', checked)}
      />
      {expiry !== undefined && onExpiryChange ? (
        <div className="app-list-row justify-between gap-3">
          <span className="app-row-label">Expires</span>
          <ExpirySelect compact ariaLabel={expiryAriaLabel} currentLabel={expiryCurrentLabel} value={expiry} disabled={disabled} onChange={onExpiryChange} />
        </div>
      ) : null}
    </div>
  )
}
