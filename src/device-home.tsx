import { DrivingPersonality } from './driving-personality.tsx'
import { Bluetooth, BluetoothOff, CircleAlert, Mic, OctagonAlert, Route, Settings, Share2, TriangleAlert, Wifi } from 'lucide-react'
import { getDeviceNotices, softwareUpdateActive, softwareUpdateChecked, softwareUpdateProgress, type getDeviceStatus } from './device-status.ts'
import { brandLogo, carBrand, carDisplayName, savedCar, type DeviceCar } from './car-brands.ts'
import { describeSoftwareError } from './software-errors.ts'
import type { DeviceFeatures } from './device-capabilities.ts'
import type { OsUpdateState, StackInfo, StackInstall } from './device-methods.ts'
import { formatDateTime } from './time-format.ts'
import { Button } from './ui.tsx'

export type DeviceHomeInfo = Parameters<typeof getDeviceStatus>[0] & {
  version?: string
  branch?: string
  osVersion?: string
  osUpdate?: OsUpdateState | null
  deviceType?: string
  car?: DeviceCar
  /** Wi-Fi name, or LAN for a wired connection. */
  networkName?: string
  connectionLabel?: string
  lastReportAt?: number
  /** Installed stack. Null when the device has none; undefined while unknown. */
  stack?: StackInfo | null
  stackInstall?: StackInstall | null
  features?: DeviceFeatures
}

const DRIVING_NOTICES = new Set(['driving-alert', 'lane-change', 'driver-lockout'])
const severity = { error: 3, warning: 2, info: 1, success: 0, neutral: 0 }
const fresh = (info: DeviceHomeInfo, now = Date.now()) => info.connected && !!info.liveState?.receivedAt && now - info.liveState.receivedAt < 5000
const enabled = (value: unknown) => value === true || value === 1 || value === '1'

/** Alerts that belong on the driving view, most severe first. */
export const drivingNotices = (info: DeviceHomeInfo) =>
  getDeviceNotices(info)
    .filter((notice) => DRIVING_NOTICES.has(notice.id))
    .sort((a, b) => severity[b.tone] - severity[a.tone])

/** Device problems for the cards below the driving view, errors first. */
export const deviceIssues = (info: DeviceHomeInfo) =>
  getDeviceNotices(info)
    .filter((notice) => !DRIVING_NOTICES.has(notice.id))
    .sort((a, b) => severity[b.tone] - severity[a.tone])

/** Car brand logo for the selected device, or the Asius mark. */
export function CarLogo({ device, info, className = '' }: { device: string; info?: DeviceHomeInfo; className?: string }) {
  const logo = brandLogo(carBrand(info?.car ?? savedCar(device)))
  return (
    <span className={`car-logo ${className}`} aria-hidden="true">
      {logo ? <img src={logo} alt="" /> : <img className="car-logo-asius" src="/asius-logo.svg" alt="" />}
    </span>
  )
}

/** Microphone state. */
export function DeviceIndicators({ info }: { info: DeviceHomeInfo }) {
  if (!fresh(info)) return null
  const recording = info.liveState?.services?.deviceState?.started === true && enabled(info.liveState?.params?.RecordAudio)
  return recording ? (
    <span className="home-recording" title="Recording audio on the device" aria-label="Recording audio on the device">
      <Mic size={15} />
    </span>
  ) : null
}

/** Count of device problems. Errors make it red, warnings amber. */
export function IssueBadge({ info, onClick }: { info: DeviceHomeInfo; onClick: () => void }) {
  const issues = deviceIssues(info).filter((notice) => notice.tone === 'error' || notice.tone === 'warning')
  if (!issues.length) return null
  const error = issues.some((notice) => notice.tone === 'error')
  const label = `${issues.length} device ${issues.length === 1 ? 'problem' : 'problems'}`
  return (
    <Button className={`home-issue-badge ${error ? 'is-error' : 'is-warning'} icon-frame`} aria-label={label} title={label} onClick={onClick}>
      {error ? <OctagonAlert size={12} /> : <TriangleAlert size={12} />}
      {issues.length}
    </Button>
  )
}

/** Read-only status for the device picker: link icons, indicators, and problem count. */
export function DeviceLinkSummary({ info, bluetooth, bluetoothAvailable }: { info: DeviceHomeInfo; bluetooth: boolean; bluetoothAvailable: boolean }) {
  if (!info.connected) return <span className="home-last-connected">{lastConnected(info)}</span>
  const internet = !!info.connectionLabel?.includes('Internet')
  const issues = deviceIssues(info).filter((notice) => notice.tone === 'error' || notice.tone === 'warning')
  const error = issues.some((notice) => notice.tone === 'error')
  return (
    <span className="home-status-line">
      {bluetoothAvailable ? <span className={`home-link-icon ${bluetooth ? 'is-connected' : ''}`}>{bluetooth ? <Bluetooth size={15} aria-label="Bluetooth connected" /> : <BluetoothOff size={15} aria-label="Bluetooth off" />}</span> : null}
      {internet ? (
        <span className="home-link-icon is-connected">
          <Wifi size={15} aria-label="Internet connected" />
        </span>
      ) : null}
      <DeviceIndicators info={info} />
      {issues.length ? (
        <span className={`home-issue-badge ${error ? 'is-error' : 'is-warning'}`}>
          {error ? <OctagonAlert size={12} /> : <TriangleAlert size={12} />}
          {issues.length}
        </span>
      ) : null}
    </span>
  )
}

/** "Last connected …" for a device that is not connected. */
export function lastConnected(info: DeviceHomeInfo, now = Date.now()) {
  const at = info.lastReportAt
  if (!at) return 'Not connected'
  const minutes = Math.round((now - at) / 60000)
  if (minutes < 1) return 'Last connected just now'
  if (minutes < 60) return `Last connected ${minutes} min ago`
  if (minutes < 24 * 60) return `Last connected ${Math.round(minutes / 60)} h ago`
  return `Last connected ${formatDateTime(new Date(at))}`
}

/** Driving alert over the map or camera, like openpilot's onroad alerts. */
type Personality = { value?: number; disabled: boolean; onChange: (value: number) => void }

type Props = {
  info: DeviceHomeInfo
  onControls: (section?: 'software' | 'network') => void
  onRoutes: (route?: string) => void
  onShare?: () => void
  personality: Personality
}

/** A short name for an installed repository, for example "owner/repo". */
export const softwareName = (stack?: StackInfo | null) => {
  if (!stack?.url) return undefined
  const path = stack.url.replace(/\.git$/, '').replace(/\/+$/, '')
  const parts = path.split(/[/:]/).filter(Boolean)
  return parts.slice(-2).join('/') || stack.url
}

/** Installed software and update state. Actions open the Software page. */
function DeviceInfoCard({ info, live, onOpen }: { info: DeviceHomeInfo; live: boolean; onOpen: () => void }) {
  const softwareUpdate = info.softwareUpdate ?? {}
  const updates = !!info.features?.updates
  const showUpdates = info.features ? info.features.show.updates : true
  const updating = live && updates && softwareUpdateActive(softwareUpdate)
  const progress = live && updates ? softwareUpdateProgress(softwareUpdate) : undefined
  const issue = live && updates ? describeSoftwareError(softwareUpdate.LastUpdateException) : undefined
  const ready = live && updates && enabled(softwareUpdate.UpdateAvailable)
  const available = live && updates && enabled(softwareUpdate.UpdaterFetchAvailable)
  const status = !showUpdates
    ? undefined
    : !live
      ? { label: 'Offline', tone: '' }
      : !updates
        ? undefined
        : progress !== undefined
          ? { label: `Updating ${progress}%`, tone: 'is-info' }
          : updating
            ? { label: 'Updating', tone: 'is-info' }
          : issue && issue.kind !== 'network'
            ? { label: 'Update failed', tone: 'is-error' }
            : ready
              ? { label: 'Update ready', tone: 'is-info' }
              : available
                ? { label: 'Update available', tone: 'is-warning' }
                : softwareUpdateChecked(softwareUpdate)
                  ? { label: 'Up to date', tone: 'is-ok' }
                  : { label: 'Not checked', tone: '' }
  const sensors = live ? info.liveState?.services : undefined
  const cpu = sensors?.deviceState?.cpuTempC
  const temperatures: number[] = Array.isArray(cpu) ? cpu.filter(Number.isFinite) : []
  const voltage = sensors?.peripheralState?.voltage
  const stack = info.stack
  const showTelemetry = info.features ? info.features.show.telemetry : true
  const showCar = info.features ? info.features.show.drivingHome || !!info.car : true
  const rows: [string, string][] = [
    ...(showCar ? ([['Car', carDisplayName(info.car) ?? 'Not identified']] as [string, string][]) : []),
    ['Software', stack === null ? 'None' : (softwareName(stack) ?? 'Not reported')],
    ['Branch', info.branch || stack?.branch || 'Not reported'],
    ...(stack?.name || info.version ? ([[stack?.name || 'openpilot', info.version || stack?.version || 'Not reported']] as [string, string][]) : []),
    ['VamOS', info.osVersion || 'Not reported'],
    ...(showTelemetry
      ? ([
          ['Device temperature', temperatures.length ? `${Math.round(Math.max(...temperatures))} °C` : '—'],
          ['Supply voltage', Number.isFinite(voltage) && voltage > 0 ? `${(voltage / 1000).toFixed(1)} V` : '—'],
        ] as [string, string][])
      : []),
    ['Network', live && info.networkName ? info.networkName : '—'],
  ]
  return (
    <section className="home-info-card" aria-label="Device information">
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value}
              {label === 'Branch' && status ? <span className={`app-badge ${status.tone}`}>{status.label}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {available && !ready ? (
        <Button variant="secondary" className="w-full" onClick={onOpen}>
          Download update
        </Button>
      ) : null}
    </section>
  )
}

/** Home content below the search: device problems, driving personality, shortcuts, and software. */
export function DeviceHome({ info, onControls, onRoutes, onShare, personality }: Props) {
  const issues = deviceIssues(info)
  const live = fresh(info)
  const updateReady = live && !!info.features?.updates && enabled(info.softwareUpdate?.UpdateAvailable)
  const description = typeof info.softwareUpdate?.UpdaterNewDescription === 'string' ? info.softwareUpdate.UpdaterNewDescription : ''
  const newVersion = description.split(/[\s/]/)[0]
  const softwareTitle = info.stack?.name || 'Software'
  return (
    <div className="device-home" aria-label="Device home">
      {updateReady ? (
        <div className="home-update" aria-live="polite">
          <strong>{newVersion ? `${softwareTitle} ${newVersion} is ready` : 'Software update ready'}</strong>
          <Button onClick={() => onControls('software')}>
            Install & restart
          </Button>
        </div>
      ) : null}
      {issues.length ? (
        <div id="home-issues" className="home-issues" aria-label="Device alerts" aria-live="polite">
          {issues.map((notice) => {
            const Icon = notice.tone === 'error' ? OctagonAlert : notice.tone === 'warning' ? TriangleAlert : CircleAlert
            return (
              <div key={notice.id} className={`home-issue issue-${notice.tone}`}>
                <Icon size={20} aria-hidden="true" />
                <span>
                  <strong>{notice.label}</strong>
                  {notice.detail ? <small>{notice.detail}</small> : null}
                  {notice.progress !== undefined ? <progress max={100} value={notice.progress} aria-label={`${notice.label} progress`} /> : null}
                </span>
                {notice.section ? <Button onClick={() => onControls(notice.section)}>Open</Button> : null}
              </div>
            )
          })}
        </div>
      ) : null}
      {(info.features ? info.features.show.programSettings : true) ? (
        <div className="home-personality">
          <DrivingPersonality value={personality.value} disabled={!live || !info.features?.programSettings || personality.disabled || personality.value === undefined} onChange={personality.onChange} />
        </div>
      ) : null}
      <nav className="home-shortcuts" aria-label="Device shortcuts">
        {info.features?.storage !== false ? (
          <Button onClick={() => onRoutes()}>
            <Route size={16} />
            Drives
          </Button>
        ) : null}
        <Button onClick={() => onControls()}>
          <Settings size={16} />
          Settings
        </Button>
        {onShare ? (
          <Button onClick={onShare}>
            <Share2 size={16} />
            Share
          </Button>
        ) : null}
      </nav>
      {info.version || info.osVersion || info.stack || info.car || (live && info.networkName) ? <DeviceInfoCard info={info} live={live} onOpen={() => onControls('software')} /> : null}
    </div>
  )
}
