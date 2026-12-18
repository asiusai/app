import type { AppRole } from './device-methods.ts'
import { Select } from './ui.tsx'

export const ROLE_LABELS: Record<AppRole, string> = { write: 'Full access', read: 'View and navigate', storage: 'Recordings only' }
export const ROLE_DESCRIPTIONS: Record<AppRole, string> = {
  write: 'Settings, terminal, updates, pairing, live video, and recordings.',
  read: 'Live status, cameras, recordings, and navigation.',
  storage: 'Read uploaded recordings only.',
}
export const ROLE_OPTIONS = (['write', 'read', 'storage'] as const).map((role) => ({ value: role, label: ROLE_LABELS[role] }))

export function RolePicker({ value, onChange, disabled }: { value: AppRole; onChange: (role: AppRole) => void; disabled?: boolean }) {
  return <Select<AppRole> ariaLabel="Access" value={value} disabled={disabled} onChange={onChange} options={ROLE_OPTIONS} />
}
