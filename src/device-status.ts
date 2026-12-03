import { describeSoftwareError } from './software-errors.ts'

export type DeviceStatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'error'

export type DeviceStatus = {
  label: string
  detail: string
  tone: DeviceStatusTone
  progress?: number
}

type LiveState = {
  ignition?: boolean | null
  gpu?: string
  navigation?: unknown
  sampledAt?: number
  ts?: number
  receivedAt?: number
  params?: Record<string, unknown>
  services?: Record<string, any>
  savedCalibration?: Record<string, unknown> | null
  car?: { brand?: string; fingerprint?: string } | null
  offroadAlerts?: { key: string; text: string; severity: number }[]
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const bool = (value: unknown) => value === true || value === 1 || value === '1'
const percent = (value: unknown) => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : undefined
}

const titleCase = (value: string) =>
  value
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (letter) => letter.toUpperCase())

export const softwareUpdateActive = (software: Record<string, unknown>) => {
  const state = text(software.UpdaterState).toLowerCase()
  return ['downloading', 'finalizing', 'installing'].some((phase) => state.includes(phase))
}

export const softwareUpdateProgress = (software: Record<string, unknown>) => {
  if (!softwareUpdateActive(software)) return undefined
  const vamos = software.VamosUpdate
  if (vamos && typeof vamos === 'object') {
    const vamosState = vamos as Record<string, unknown>
    if (['writing', 'verified', 'ready'].includes(text(vamosState.state))) {
      const vamosProgress = percent(vamosState.progress)
      if (vamosProgress !== undefined) return vamosProgress
    }
  }
  return percent(software.UpdaterProgress)
}

type StatusInput = {
  connected: boolean
  liveState?: LiveState
  software: Record<string, unknown>
  restarting?: boolean
  now?: number
}

export type DeviceNotice = DeviceStatus & { id: string; section?: 'software'; maneuver?: 'left' | 'right' | 'blocked' | 'changing' }

const isFresh = ({ connected, liveState, now = Date.now() }: StatusInput) => {
  const received = liveState?.receivedAt ?? (liveState?.ts ? liveState.ts * 1000 : 0)
  // A new snapshot can arrive between the home screen's one-second clock ticks.
  return connected && received > 0 && now - received < 5000
}

export const getHomeVehicleStatus = (input: StatusInput) => {
  if (!isFresh(input) || !input.liveState) return undefined
  const metric = input.liveState.params?.IsMetric === undefined || bool(input.liveState.params.IsMetric)
  const started = input.liveState?.services?.deviceState?.started
  if (started === false) return { speed: 0, unit: metric ? 'km/h' : 'mph', gear: undefined, cruise: undefined }
  if (started !== true) return undefined
  const car = input.liveState.services?.carState
  if (car?.canValid !== true) return undefined
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const velocity = finite(car.vEgoCluster) && car.vEgoCluster > 0 ? car.vEgoCluster : car.vEgo
  const gear = (
    {
      park: ['P', 'Park'],
      reverse: ['R', 'Reverse'],
      neutral: ['N', 'Neutral'],
      drive: ['D', 'Drive'],
      sport: ['S', 'Sport'],
      low: ['L', 'Low'],
      brake: ['B', 'Brake'],
      eco: ['E', 'Eco'],
      manumatic: ['M', 'Manual'],
    } as Record<string, [string, string]>
  )[car.gearShifter]
  const speed = finite(velocity) ? Math.round(Math.max(0, velocity) * (metric ? 3.6 : 2.236936)) : undefined
  const engaged = input.liveState.services?.selfdriveState?.enabled === true
  const cruise = engaged && finite(car.vCruiseCluster) && car.vCruiseCluster > 0 && car.vCruiseCluster < 255 ? Math.round(car.vCruiseCluster * (metric ? 1 : 0.621371)) : undefined
  return speed === undefined && !gear ? undefined : { speed, unit: metric ? 'km/h' : 'mph', gear, ...(cruise !== undefined ? { cruise } : {}) }
}

export const getDeviceNotices = (input: StatusInput): DeviceNotice[] => {
  if (!isFresh(input)) return []
  const { liveState, software } = input
  const services = liveState?.services ?? {}
  const started = services.deviceState?.started === true
  const selfdrive = started ? services.selfdriveState : undefined
  const monitoring = started ? services.driverMonitoringState : undefined
  const lockedOut = monitoring?.lockout === true
  const notices: DeviceNotice[] = []
  const events = started && Array.isArray(services.onroadEvents) ? services.onroadEvents : []
  const lanePrompts = {
    preLaneChangeLeft: { label: 'Change lane left', detail: 'Steer left to confirm when safe', maneuver: 'left', tone: 'info' },
    preLaneChangeRight: { label: 'Change lane right', detail: 'Steer right to confirm when safe', maneuver: 'right', tone: 'info' },
    laneChangeBlocked: { label: 'Lane change blocked', detail: 'Vehicle in blind spot', maneuver: 'blocked', tone: 'warning' },
    laneChange: { label: 'Changing lanes', detail: '', maneuver: 'changing', tone: 'info' },
  } satisfies Record<string, Omit<DeviceNotice, 'id'>>
  const alertEvent = text(selfdrive?.alertType).split('/')[0]
  const alert = [text(selfdrive?.alertText1), text(selfdrive?.alertText2)].filter(Boolean).join(': ')
  const activeAlert = !!alert && selfdrive?.alertSize !== 'none'
  const eventPrompt = text(events.find((event: any) => Object.hasOwn(lanePrompts, text(event.name)))?.name)
  const laneEvent = activeAlert ? alertEvent : eventPrompt
  const lanePrompt = lanePrompts[laneEvent as keyof typeof lanePrompts]
  if (lanePrompt && (activeAlert || selfdrive?.enabled === true || selfdrive?.active === true) && selfdrive?.alertStatus !== 'critical') {
    notices.push({ id: 'lane-change', ...lanePrompt, detail: alert || lanePrompt.detail })
  } else if (activeAlert && !(lockedOut && alertEvent === 'tooDistracted' && selfdrive?.alertStatus !== 'critical')) {
    notices.push({ id: 'driving-alert', label: selfdrive?.alertStatus === 'critical' ? 'Critical alert' : 'Attention needed', detail: alert, tone: selfdrive?.alertStatus === 'critical' ? 'error' : 'warning' })
  }

  const processes = Array.isArray(services.managerState?.processes) ? services.managerState.processes : []
  const failed = processes.filter((process: any) => process.shouldBeRunning && !process.running)
  if (failed.length) {
    const names = failed
      .slice(0, 3)
      .map((process: any) => process.name)
      .join(', ')
    notices.push({ id: 'processes', label: 'Openpilot error', detail: `${names}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}`, tone: 'error' })
  }
  for (const alert of [...(liveState?.offroadAlerts ?? [])].sort((a, b) => b.severity - a.severity)) {
    if (started && !(alert.key.startsWith('Offroad_Chestnut') && alert.severity >= 0)) continue
    if (alert.key === 'Offroad_UpdateFailed' && describeSoftwareError(software.LastUpdateException)?.kind === 'network') continue
    notices.push({
      id: alert.key,
      label: titleCase(alert.key.replace(/^Offroad_/, '')),
      detail: alert.text,
      tone: alert.severity > 0 ? 'error' : alert.severity < 0 ? 'info' : 'warning',
      section: alert.key === 'Offroad_UpdateFailed' ? 'software' : undefined,
    })
  }

  const chestnutNotice = notices.some((notice) => notice.id.startsWith('Offroad_Chestnut') && notice.tone !== 'info')
  if (!chestnutNotice && ['failed', 'uncompiled'].includes(liveState?.gpu ?? '') && !(activeAlert && alertEvent.startsWith('bigModel'))) {
    notices.push({
      id: 'gpu',
      label: 'External GPU unavailable',
      tone: 'warning',
      detail: liveState?.gpu === 'uncompiled' ? 'Big-model files are missing. Update openpilot.' : 'The big model is not running. Check USB and power, then restart the car.',
    })
  }

  if (lockedOut) {
    const minutes = monitoring.lockoutMinutesRemaining
    notices.push({
      id: 'driver-lockout',
      label: 'Too distracted',
      detail: Number.isInteger(minutes) && minutes > 0 ? `${minutes} minute${minutes === 1 ? '' : 's'} left` : 'Wait for the lockout to end',
      tone: 'warning',
    })
  }

  // Normal driver disengagements are not faults. Refused engagement still appears through the active driving alert.
  const blocking = events.find(
    (event: any) => !event.userDisable && !(lockedOut && event.name === 'tooDistracted') && !text(event.name).startsWith('calibration') && (event.immediateDisable || event.softDisable || event.noEntry || event.permanent),
  )
  if (!activeAlert && blocking) notices.push({ id: 'onroad-event', label: 'Openpilot unavailable', detail: titleCase(text(blocking.name)), tone: 'warning' })

  const calibration = services.extrinsicsCalibration ?? liveState?.savedCalibration
  if (calibration?.calStatus && calibration.calStatus !== 'calibrated') {
    const progress = percent(calibration.calPerc)
    notices.push(
      calibration.calStatus === 'invalid'
        ? { id: 'calibration', label: 'Calibration error', detail: 'Reset calibration before driving', tone: 'error', progress }
        : { id: 'calibration', label: services.extrinsicsCalibration ? 'Calibrating' : 'Calibration incomplete', detail: progress === undefined ? 'Drive to complete calibration' : `${progress}% complete`, tone: 'warning', progress },
    )
  }

  return notices
}

export const getDeviceStatus = (input: StatusInput): DeviceStatus => {
  if (input.restarting) return { label: 'Restarting', detail: 'Starting and building openpilot', tone: 'info' }
  if (!isFresh(input)) return { label: input.connected ? 'Waiting for device' : 'Offline', detail: input.connected ? 'No recent device state' : 'No active connection', tone: 'neutral' }
  const notice = getDeviceNotices(input)[0]
  if (notice) {
    const { id: _id, section: _section, ...status } = notice
    return status
  }
  const services = input.liveState?.services ?? {}
  if (services.deviceState?.started) {
    if (services.selfdriveState?.enabled || services.selfdriveState?.active) return { label: 'Openpilot engaged', detail: 'Driving assistance is active', tone: 'success' }
    return {
      label: services.selfdriveState?.engageable === false ? 'Openpilot unavailable' : 'Ready to drive',
      detail: services.selfdriveState?.engageable === false ? 'Check the current vehicle alerts' : 'Device is onroad',
      tone: services.selfdriveState?.engageable === false ? 'warning' : 'success',
    }
  }
  if (!services.managerState) return { label: 'Starting openpilot', detail: 'Waiting for manager state', tone: 'info' }
  return { label: 'Offroad', detail: 'Device is ready', tone: 'neutral' }
}
