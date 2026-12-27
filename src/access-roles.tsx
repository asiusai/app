import type { PeerPermissions } from './device-methods.ts'
import { ToggleRow } from './ui.tsx'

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
