import { DrivingPersonality } from './driving-personality.tsx'
import { Bluetooth, BluetoothOff, CircleAlert, Mic, OctagonAlert, Route, Settings, Share2, TriangleAlert, Wifi } from 'lucide-react'
import { getDeviceNotices, softwareUpdateProgress, type getDeviceStatus } from './device-status.ts'
import { brandLogo, carBrand, carDisplayName, savedCar, type DeviceCar } from './car-brands.ts'
import { describeSoftwareError } from './software-errors.ts'
import type { DeviceFeatures } from './device-capabilities.ts'
import type { OsUpdateState } from './app-state.ts'
import type { SoftwareInfo, SoftwareInstall } from './openpilot-methods.ts'
import { formatDateTime } from './time-format.ts'
import { Button } from './ui.tsx'

export type DeviceHomeInfo = Parameters<typeof getDeviceStatus>[0] & {
  version?: string
  branch?: string
  osVersion?: string
  osUpdate?: OsUpdateState | null
  deviceType?: string
  car?: DeviceCar
  wifiName?: string
  connectionLabel?: string
  lastReportAt?: number
  /** Installed software. Null when the device has none; undefined while unknown. */
  software?: SoftwareInfo | null
  softwareInstall?: SoftwareInstall | null
  program?: { name: string; version?: string | null } | null
  busy?: string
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

/** Chestnut and microphone state. */
export function DeviceIndicators({ info }: { info: DeviceHomeInfo }) {
  if (!fresh(info)) return null
  const deviceState = info.liveState?.services?.deviceState
  const gpu = info.liveState?.gpu
  const labels: Record<string, string> = {
    active: 'Chestnut: big model running',
    loading: 'Chestnut: loading big model',
    ready: 'Chestnut connected: ready',
    uncompiled: 'Chestnut: model files missing',
    failed: 'Chestnut: error',
  }
  const showGpu = !!deviceState && (deviceState.chestnutPresent === true || ['loading', 'failed', 'uncompiled'].includes(gpu ?? ''))
  const icon = gpu === 'active' ? 'chestnut_green.png' : ['failed', 'uncompiled'].includes(gpu ?? '') ? 'chestnut_orange.png' : 'chestnut.png'
  const recording = deviceState?.started === true && enabled(info.liveState?.params?.RecordAudio)
  return (
    <>
      {showGpu ? (
        <span className={`home-gpu${gpu === 'loading' ? ' is-loading' : ''}`} title={labels[gpu ?? ''] ?? 'Chestnut: status unavailable'} aria-label={labels[gpu ?? ''] ?? 'Chestnut: status unavailable'}>
          <img src={`/in-car/${icon}`} alt="" />
        </span>
      ) : null}
      {recording ? (
        <span className="home-recording" title="Recording audio on the device" aria-label="Recording audio on the device">
          <Mic size={15} />
        </span>
      ) : null}
    </>
  )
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
  onShare: () => void
  personality: Personality
}

/** A short name for an installed repository, for example "owner/repo". */
export const softwareName = (software?: SoftwareInfo | null) => {
  if (!software?.url) return undefined
  const path = software.url.replace(/\.git$/, '').replace(/\/+$/, '')
  const parts = path.split(/[/:]/).filter(Boolean)
  return parts.slice(-2).join('/') || software.url
}

/** Installed software and update state. Actions open the Software page. */
function DeviceInfoCard({ info, live, onOpen }: { info: DeviceHomeInfo; live: boolean; onOpen: () => void }) {
  const softwareUpdate = info.softwareUpdate ?? {}
  const updates = !!info.features?.updates
  const progress = live && updates ? softwareUpdateProgress(softwareUpdate) : undefined
  const issue = live && updates ? describeSoftwareError(softwareUpdate.LastUpdateException) : undefined
  const ready = live && updates && enabled(softwareUpdate.UpdateAvailable)
  const available = live && updates && enabled(softwareUpdate.UpdaterFetchAvailable)
  const status = !updates
    ? undefined
    : !live
      ? { label: 'Offline', tone: '' }
      : progress !== undefined
        ? { label: `Updating ${progress}%`, tone: 'is-info' }
        : issue && issue.kind !== 'network'
          ? { label: 'Update failed', tone: 'is-error' }
          : ready
            ? { label: 'Update ready', tone: 'is-info' }
            : available
              ? { label: 'Update available', tone: 'is-warning' }
              : { label: 'Up to date', tone: 'is-ok' }
  const sensors = live ? info.liveState?.services : undefined
  const cpu = sensors?.deviceState?.cpuTempC
  const temperatures: number[] = Array.isArray(cpu) ? cpu.filter(Number.isFinite) : []
  const voltage = sensors?.peripheralState?.voltage
  const program = info.program
  const telemetry = !!info.features?.telemetry
  const rows: [string, string][] = [
    ...(info.features?.drivingHome || info.car ? ([['Car', carDisplayName(info.car) ?? 'Not identified']] as [string, string][]) : []),
    ['Software', info.software === null ? 'None' : (softwareName(info.software) ?? 'Not reported')],
    ['Branch', info.branch || info.software?.branch || 'Not reported'],
    ...(program ? ([[program.name, info.version || program.version || 'Not reported']] as [string, string][]) : []),
    ['VamOS', info.osVersion || 'Not reported'],
    ...(telemetry
      ? ([
          ['Device temperature', temperatures.length ? `${Math.round(Math.max(...temperatures))} °C` : '—'],
          ['Supply voltage', Number.isFinite(voltage) && voltage > 0 ? `${(voltage / 1000).toFixed(1)} V` : '—'],
        ] as [string, string][])
      : []),
    ['Wi-Fi', live && info.wifiName ? info.wifiName : '—'],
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
      {ready || available ? (
        <Button variant={ready ? 'primary' : 'secondary'} className="w-full" disabled={ready && !!info.busy} title={ready && info.busy ? `Device is busy: ${info.busy}` : undefined} onClick={onOpen}>
          {ready ? 'Install & restart' : 'Download update'}
        </Button>
      ) : null}
    </section>
  )
}

/** Busy lock from the device. Restricted actions wait until it clears. */
export function BusyNotice({ reason }: { reason?: string }) {
  if (!reason) return null
  return (
    <div className="home-issue issue-info" role="status">
      <CircleAlert size={20} aria-hidden="true" />
      <span>
        <strong>Device busy: {reason}</strong>
        <small>Pairing, updates, restarts, resets, terminal and SSH changes wait until the device is free.</small>
      </span>
    </div>
  )
}

/** Home content below the search: device problems, driving personality, shortcuts, and software. */
export function DeviceHome({ info, onControls, onRoutes, onShare, personality }: Props) {
  const issues = deviceIssues(info)
  const live = fresh(info)
  const updateReady = live && !!info.features?.updates && enabled(info.softwareUpdate?.UpdateAvailable)
  const description = typeof info.softwareUpdate?.UpdaterNewDescription === 'string' ? info.softwareUpdate.UpdaterNewDescription : ''
  const newVersion = description.split(/[\s/]/)[0]
  const programName = info.program?.name || 'Software'
  return (
    <div className="device-home" aria-label="Device home">
      {updateReady ? (
        <div className="home-update" aria-live="polite">
          <strong>{newVersion ? `${programName} ${newVersion} is ready` : 'Software update ready'}</strong>
          <Button disabled={!!info.busy} title={info.busy ? `Device is busy: ${info.busy}` : undefined} onClick={() => onControls('software')}>
            Install & restart
          </Button>
        </div>
      ) : null}
      {live ? <BusyNotice reason={info.busy} /> : null}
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
      {info.features?.programSettings ? (
        <div className="home-personality">
          <DrivingPersonality value={personality.value} disabled={!live || personality.disabled || personality.value === undefined} onChange={personality.onChange} />
        </div>
      ) : null}
      <nav className="home-shortcuts" aria-label="Device shortcuts">
        <Button onClick={() => onRoutes()}>
          <Route size={16} />
          Drives
        </Button>
        <Button onClick={() => onControls()}>
          <Settings size={16} />
          Settings
        </Button>
        <Button onClick={onShare}>
          <Share2 size={16} />
          Share
        </Button>
      </nav>
      {info.version || info.osVersion || info.software || info.car || (live && info.wifiName) ? <DeviceInfoCard info={info} live={live} onOpen={() => onControls('software')} /> : null}
    </div>
  )
}
