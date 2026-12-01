import { ArrowLeft, ArrowRight, ArrowLeftRight, Route, Settings, CircleAlert, TriangleAlert, BatteryMedium, Download, EthernetPort, Mic, PowerOff, Satellite, Signal, Thermometer, Wifi, WifiOff } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { gpsConnection } from './gps-status.ts'
import { getDeviceNotices, type getDeviceStatus, getHomeVehicleStatus } from './device-status.ts'
import { Button } from './ui.tsx'

export type DeviceHomeInfo = Parameters<typeof getDeviceStatus>[0] & { version?: string; branch?: string }

type Props = {
  info: DeviceHomeInfo
  onControls: (section?: 'software' | 'network') => void
  onRoutes: (route?: string) => void
  onLive: () => void
  navigation?: ReactNode
  live?: boolean
}

export function DeviceStatusSummary({ info }: { info: DeviceHomeInfo }) {
  const fresh = info.connected && !!info.liveState?.receivedAt && Date.now() - info.liveState.receivedAt < 5000
  const device = fresh ? (info.liveState?.services?.deviceState ?? {}) : {}
  const peripheral = fresh ? (info.liveState?.services?.peripheralState ?? {}) : {}
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const temperature = Math.max(0, ...[...(Array.isArray(device.cpuTempC) ? device.cpuTempC : []), ...(Array.isArray(device.gpuTempC) ? device.gpuTempC : []), device.memoryTempC].filter(finite))
  const number = (value: number) => value.toFixed(1)
  const voltage = finite(peripheral.voltage) && peripheral.voltage > 0 ? `${number(peripheral.voltage / 1000)}V` : undefined
  const readings = [
    {
      label: 'Temperature',
      icon: Thermometer,
      color: ['red', 'danger', 2, 3].includes(device.thermalStatus) ? 'text-red-400' : ['yellow', 1].includes(device.thermalStatus) ? 'text-amber-400' : 'text-orange-300',
      value: temperature > 0 ? `${Math.round(temperature)}°C` : undefined,
    },
    { label: 'Voltage', icon: BatteryMedium, color: 'text-amber-400', value: voltage },
  ]
  return (
    <div className="home-device-status" aria-label="Device status">
      {readings.map(({ label, value, icon: Icon, color }) => (
        <span key={label} title={label} aria-label={`${label}: ${value || '-'}`} className={`home-reading home-reading-${label.toLowerCase()} inline-flex items-center gap-1.5`}>
          <Icon size={13} className={value ? color : 'text-zinc-500'} aria-hidden="true" />
          {value || '-'}
        </span>
      ))}
    </div>
  )
}

export function DeviceHomeAlerts({ info, onControls }: { info: DeviceHomeInfo; onControls: Props['onControls'] }) {
  const priority = { error: 3, warning: 2, info: 1, success: 0, neutral: 0 }
  const notices = getDeviceNotices(info).sort((a, b) => priority[b.tone] - priority[a.tone])
  if (!notices.length) return null
  return (
    <div className="home-notices" aria-label="Device alerts" aria-live="polite">
      {notices.map((notice) => {
        const Element = notice.maneuver ? 'div' : Button
        const Icon =
          notice.maneuver === 'left' ? ArrowLeft : notice.maneuver === 'right' ? ArrowRight : notice.maneuver === 'changing' ? ArrowLeftRight : notice.id === 'update' ? Download : notice.tone === 'warning' ? TriangleAlert : CircleAlert
        return (
          <Element key={notice.id} className={`home-notice notice-${notice.tone}`} onClick={notice.maneuver ? undefined : () => onControls(notice.section)}>
            <Icon size={notice.maneuver ? 26 : 19} />
            <span>
              <strong>{notice.label}</strong>
              {notice.detail ? <small>{notice.detail}</small> : null}
              {notice.progress !== undefined ? <progress max={100} value={notice.progress} aria-label={`${notice.label} progress`} /> : null}
            </span>
          </Element>
        )
      })}
    </div>
  )
}

export function DeviceHome({ info, onControls, onRoutes, onLive, live = false, navigation }: Props) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const fresh = !!info.liveState?.receivedAt && info.connected && now - info.liveState.receivedAt < 5000
  const started = fresh ? info.liveState?.services?.deviceState?.started : undefined
  const vehicle = fresh ? getHomeVehicleStatus(info) : undefined
  const gear = started === false ? undefined : vehicle?.gear
  const gearLabel = started === false ? 'Ignition off' : vehicle?.gear ? `Gear: ${vehicle.gear[1]}` : 'Gear unavailable'
  const deviceState = fresh ? info.liveState?.services?.deviceState : undefined
  const gps = fresh ? gpsConnection(info.liveState?.services, info.liveState?.sampledAt) : 'disconnected'
  const gpsLabel = { good: 'GPS: good fix (estimated accuracy within 10 m)', weak: 'GPS: low or unknown accuracy', 'no-fix': 'GPS connected: no satellite fix', disconnected: 'GPS disconnected or unavailable' }[gps]
  const gpsColor = { good: 'text-emerald-400', weak: 'text-amber-400', 'no-fix': 'text-red-400', disconnected: 'text-zinc-500' }[gps]
  const params = fresh ? info.liveState?.params : undefined
  const enabled = (value: unknown) => value === true || value === 1 || value === '1'
  const networkType = String(deviceState?.networkType ?? '')
  const wifi = networkType === 'wifi' || networkType === '1'
  const ethernet = networkType === 'ethernet' || networkType === '6'
  const cellular = ({ cell2G: '2G', cell3G: '3G', cell4G: 'LTE', cell5G: '5G', 2: '2G', 3: '3G', 4: 'LTE', 5: '5G' } as Record<string, string>)[networkType]
  const NetworkIcon = wifi ? Wifi : ethernet ? EthernetPort : cellular ? Signal : WifiOff
  const networkLabel = wifi ? 'Wi-Fi' : ethernet ? 'Ethernet' : cellular || 'Offline'
  const gpu = fresh ? info.liveState?.gpu : undefined
  const gpuLabels: Record<string, string> = {
    active: 'External GPU: big model running',
    loading: 'External GPU: loading big model',
    ready: 'External GPU connected: ready',
    uncompiled: 'External GPU: model files missing',
    failed: 'External GPU: error',
  }
  const showGpu = !!deviceState && (deviceState.chestnutPresent === true || ['loading', 'failed', 'uncompiled'].includes(gpu ?? ''))
  const gpuLabel = gpuLabels[gpu ?? ''] ?? 'External GPU: status unavailable'
  const gpuIcon = gpu === 'active' ? 'chestnut_green.png' : ['failed', 'uncompiled'].includes(gpu ?? '') ? 'chestnut_orange.png' : 'chestnut.png'
  return (
    <div className="device-home" aria-label="Device home">
      <div className="device-home-content">
        <div className="home-heading">
          <div className="home-indicators" aria-label="Device indicators">
            <span className={`home-gear ${gear ? '' : 'is-off'}`} title={gearLabel} aria-label={gearLabel}>
              {gear ? gear[0] : <PowerOff size={21} aria-hidden="true" />}
            </span>
            {networkType ? (
              <Button onClick={() => onControls('network')} aria-label={`Device network settings: ${networkLabel}`} title={networkLabel}>
                <NetworkIcon size={21} />
              </Button>
            ) : null}
            <span title={gpsLabel} aria-label={gpsLabel}>
              <Satellite size={21} className={gpsColor} aria-hidden="true" />
            </span>
            {showGpu ? (
              <span className={`home-gpu${gpu === 'loading' ? ' is-loading' : ''}`} title={gpuLabel} aria-label={gpuLabel}>
                <img src={`/in-car/${gpuIcon}`} alt="" />
              </span>
            ) : null}
            {started && enabled(params?.RecordAudio) ? (
              <span title="Recording audio on the device" aria-label="Recording audio on the device">
                <Mic size={21} />
              </span>
            ) : null}
            <div className="home-camera-controls">
              <Button className="home-live-toggle" aria-label="Live view" aria-pressed={live} title={live ? 'Close live video' : 'Live view'} onClick={onLive} disabled={!live && !info.connected}>
                <span className="home-live-dot" aria-hidden="true" />
                <span>Live</span>
              </Button>
              <Button className="home-shortcut" aria-label="Routes" title="Routes" onClick={() => onRoutes()}>
                <Route size={21} />
              </Button>
              <Button className="home-shortcut" aria-label="Settings" title="Settings" onClick={() => onControls()}>
                <Settings size={21} />
              </Button>
            </div>
          </div>
        </div>
        {navigation}
      </div>
    </div>
  )
}
