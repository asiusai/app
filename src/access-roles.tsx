import type { AppRole } from './device-methods.ts'
import { Select } from './ui.tsx'

export const ROLE_LABELS: Record<AppRole, string> = { write: 'Full access', read: 'View and navigate', storage: 'Recordings only' }
export const ROLE_DETAILS: Record<AppRole, string> = {
  write: 'Live view, recordings, navigation, settings, software, and the terminal.',
  read: 'Live view, recordings, and navigation. No settings, software, or terminal. Use it for a car screen.',
  storage: 'Reads uploaded recordings. It never connects to the device.',
}
export const ROLE_OPTIONS = (['write', 'read', 'storage'] as const).map((role) => ({ value: role, label: ROLE_LABELS[role] }))

export function RolePicker({ value, onChange, disabled }: { value: AppRole; onChange: (role: AppRole) => void; disabled?: boolean }) {
  return (
    <div className="grid gap-2">
      <Select<AppRole> ariaLabel="Access" value={value} disabled={disabled} onChange={onChange} options={ROLE_OPTIONS} />
      <p className="setup-step-detail">{ROLE_DETAILS[value]}</p>
    </div>
  )
}
