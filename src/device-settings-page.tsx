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

const WRITE_SECTIONS = new Set<string>(['controls', 'network', 'access', 'software'])

const DEVELOPER_TOOLS = [
  ['developer', 'Developer settings', Code2],
  ['params', 'Parameters', Variable],
  ['ssh', 'Terminal', SquareTerminal],
  ['cabana', 'Cabana', FileCode2],
] as const

export function SettingsMenu({ session }: { session: Pick<AppSession, 'setMode' | 'features'> }) {
  const { setMode, features } = session
  // Parameters and Cabana stay visible unless no software is installed or a running program omits them.
  const tools = DEVELOPER_TOOLS.filter(([target]) =>
    target === 'cabana' ? features.show.live : !features.write ? false : target === 'params' ? features.show.parameters : true,
  )
  // A read app (a car screen) has app settings and Cabana only. The device decides; this only hides what it refuses.
  const sections = DEVICE_SETTINGS_SECTIONS.filter(([target]) => features.write || !WRITE_SECTIONS.has(target))
  return (
    <div className="settings-menu">
      {features.write ? null : <p className="app-notice">This app can view this device and set the navigation. Ask the owner for full access to change settings.</p>}
      <div className="device-section-links">
        {sections.map(([target, label, Icon]) => (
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
      {tools.length ? (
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
      ) : null}
    </div>
  )
}
