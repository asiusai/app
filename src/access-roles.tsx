import type { AppRole } from './device-methods.ts'
import { SegmentedControl } from './ui.tsx'

/** Roles that an invitation can grant. The storage role comes only from addStoragePeer ("Share with Asius"). */
export type InviteRole = Exclude<AppRole, 'storage'>

export const ROLE_LABELS: Record<AppRole, string> = { write: 'Full access', read: 'View and navigate', storage: 'Recordings only' }
export const ROLE_DETAILS: Record<AppRole, string> = {
  write: 'Live view, recordings, navigation, settings, software, and the terminal.',
  read: 'Live view, recordings, and navigation. No settings, software, or terminal. Use it for a car screen.',
  storage: 'Reads uploaded recordings. It never connects to the device.',
}

export function RolePicker({ value, onChange, disabled }: { value: InviteRole; onChange: (role: InviteRole) => void; disabled?: boolean }) {
  return (
    <div className="grid gap-2">
      <SegmentedControl<InviteRole>
        ariaLabel="Access"
        value={value}
        disabled={disabled}
        onChange={onChange}
        options={[
          { value: 'write', label: ROLE_LABELS.write },
          { value: 'read', label: ROLE_LABELS.read },
        ]}
      />
      <p className="setup-step-detail">{ROLE_DETAILS[value]}</p>
    </div>
  )
}
