import { ChevronRight, Code2, FileCode2, LockKeyhole, Package, Settings, SlidersHorizontal, SquareTerminal, Variable, Wifi } from 'lucide-react'
import { Button } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'

export const DEVICE_SETTINGS_SECTIONS = [
  ['controls', 'Controls', SlidersHorizontal],
  ['network', 'Network', Wifi],
  ['access', 'Access', LockKeyhole],
  ['software', 'Software', Package],
  ['app-settings', 'App settings', Settings],
] as const

const DEVELOPER_TOOLS = [
  ['developer', 'Developer settings', Code2],
  ['params', 'Parameters', Variable],
  ['ssh', 'Terminal', SquareTerminal],
  ['cabana', 'Cabana', FileCode2],
] as const

export function SettingsMenu({ session }: { session: Pick<AppSession, 'setMode' | 'features'> }) {
  const { setMode, features } = session
  // Parameters and Cabana stay visible unless no software is installed or a running program omits them.
  const tools = DEVELOPER_TOOLS.filter(([target]) => (target === 'params' ? features.show.parameters : target === 'cabana' ? features.show.live : true))
  return (
    <div className="settings-menu">
      <div className="device-section-links">
        {DEVICE_SETTINGS_SECTIONS.map(([target, label, Icon]) => (
          <Button key={target} onClick={() => setMode(target)}>
            <span className="section-link-icon">
              <Icon size={20} />
            </span>
            <span>
              <strong>{label}</strong>
            </span>
            <ChevronRight size={17} />
          </Button>
        ))}
      </div>
      <section className="device-settings-section" aria-labelledby="developer-tools">
        <h2 id="developer-tools">Developer</h2>
        <div className="device-section-links">
          {tools.map(([target, label, Icon]) => (
            <Button key={target} onClick={() => setMode(target)}>
              <span className="section-link-icon">
                <Icon size={20} />
              </span>
              <span>
                <strong>{label}</strong>
              </span>
              <ChevronRight size={17} />
            </Button>
          ))}
        </div>
      </section>
    </div>
  )
}
