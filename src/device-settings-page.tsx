import { ChevronRight, Code2, LockKeyhole, Package, Settings, SlidersHorizontal, Wifi } from 'lucide-react'
import { Button } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'

export const DEVICE_SETTINGS_SECTIONS = [
  ['controls', 'Controls', 'Driving preferences and device name', SlidersHorizontal],
  ['network', 'Network', 'Internet and Tailscale', Wifi],
  ['access', 'Access', 'Pairing and authorized apps', LockKeyhole],
  ['software', 'Software', 'Version and updates', Package],
  ['developer', 'Developer', 'Testing and terminal', Code2],
  ['app-settings', 'App settings', 'Appearance, units and app identity', Settings],
] as const

export function SettingsMenu({ session }: { session: Pick<AppSession, 'setMode'> }) {
  const { setMode } = session
  return (
    <div className="device-section-links">
      {DEVICE_SETTINGS_SECTIONS.map(([target, label, description, Icon]) => (
        <Button key={target} onClick={() => setMode(target)}>
          <span className="section-link-icon">
            <Icon size={20} />
          </span>
          <span>
            <strong>{label}</strong>
            <small>{description}</small>
          </span>
          <ChevronRight size={17} />
        </Button>
      ))}
    </div>
  )
}
