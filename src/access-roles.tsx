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
  ariaLabel = 'Access expiry',
}: {
  value: ExpiryPreset
  onChange: (next: ExpiryPreset) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  return (
    <Select
      ariaLabel={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={EXPIRY_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
    />
  )
}

export function normalizePermissions(value: PeerPermissions): PeerPermissions {
  const write = value.write
  return { storage: value.storage, read: value.read || write, write }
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
    next = { storage: current.storage, read: enabled ? true : current.read, write: enabled }
  } else if (key === 'read') {
    next = { storage: current.storage, read: enabled, write: enabled ? current.write : false }
  } else {
    next = { storage: enabled, read: current.read, write: current.write }
  }
  if (!next.storage && !next.read && !next.write) return undefined
  return next
}

export function permissionsSummary(permissions: PeerPermissions): string {
  const parts: string[] = []
  if (permissions.write) parts.push('Full control')
  else if (permissions.read) parts.push('View & navigate')
  if (permissions.storage) parts.push('Recordings')
  return parts.join(' + ') || 'No access'
}

export function permissionsDescription(permissions: PeerPermissions): string {
  const items: string[] = []
  if (permissions.write) items.push('settings, files, terminal, updates, pairing')
  else if (permissions.read) items.push('live status, cameras, navigation')
  if (permissions.storage) items.push('routes and logs')
  if (!items.length) return 'Select at least one permission.'
  const text = items.join(', ')
  return `${text[0].toUpperCase()}${text.slice(1)}.`
}

export function PermissionsPicker({
  value,
  onChange,
  disabled,
}: {
  value: PeerPermissions
  onChange: (next: PeerPermissions) => void
  disabled?: boolean
}) {
  const apply = (key: keyof PeerPermissions, enabled: boolean) => {
    const next = togglePermission(value, key, enabled)
    if (next) onChange(next)
  }
  return (
    <div className="app-list">
      <ToggleRow
        label="Routes & recordings"
        description="Read uploaded routes, summaries, and logs (works offline)."
        checked={value.storage}
        disabled={disabled || (value.storage && !value.read && !value.write)}
        onChange={(checked) => apply('storage', checked)}
      />
      <ToggleRow
        label="View & navigate"
        description="Connect to the device, read live state and settings, and set navigation."
        checked={value.read}
        disabled={disabled || (value.read && !value.storage && !value.write)}
        onChange={(checked) => apply('read', checked)}
      />
      <ToggleRow
        label="Full control, files & terminal"
        description="Change settings and params, edit files, run commands, and manage access."
        checked={value.write}
        disabled={disabled}
        onChange={(checked) => apply('write', checked)}
      />
    </div>
  )
}
