import { formatDateTime } from './time-format.ts'

export const asBool = (value: unknown) => value === true || value === '1' || value === 1

export const display = (value: unknown) => {
  if (value === undefined || value === null || value === '') return 'N/A'
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 10) / 10) : 'N/A'
  if (typeof value === 'string') return value.length > 80 ? `${value.slice(0, 80)}...` : value
  return JSON.stringify(value)
}

const NAIVE_ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

const parseDate = (value: unknown) => {
  const date =
    typeof value === 'number'
      ? new Date(value * 1000)
      : typeof value === 'string'
        ? new Date(NAIVE_ISO_TIME.test(value.trim()) ? `${value.trim().replace(' ', 'T')}Z` : value)
        : undefined
  return date && Number.isFinite(date.getTime()) ? date : undefined
}

export const displayMinute = (value: unknown) => {
  const date = parseDate(value)
  return date ? formatDateTime(date) : display(value)
}

export const latestTime = (...values: unknown[]) => {
  let latest: { value: unknown; ms: number } | undefined
  for (const value of values) {
    const date = parseDate(value)
    if (date && (!latest || date.getTime() > latest.ms)) latest = { value, ms: date.getTime() }
  }
  return latest?.value ?? values.find((value) => value !== undefined && value !== null && value !== '')
}

export type ReleaseNoteBlock = { kind: 'h1' | 'h2' | 'h3' | 'p' | 'li'; text: string }

export const parseReleaseNotes = (value: unknown): ReleaseNoteBlock[] => {
  if (typeof value !== 'string') return []
  let html = value
  for (let pass = 0; pass < 2; pass++) {
    const decoded = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''
    if (!/<\/?[a-z][^>]*>/i.test(html) && /<\/?[a-z][^>]*>/i.test(decoded)) {
      html = decoded
      continue
    }
    break
  }
  const document = new DOMParser().parseFromString(html, 'text/html')
  const elements = Array.from(document.body.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li'))
  if (elements.length) {
    return elements.flatMap((element) => {
      const text = element.textContent?.trim()
      if (!text) return []
      const tag = element.tagName.toLowerCase()
      const kind: ReleaseNoteBlock['kind'] = tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : tag.startsWith('h') ? 'h3' : tag === 'li' ? 'li' : 'p'
      return [{ kind, text }]
    })
  }
  return (document.body.textContent ?? '')
    .split('\n')
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => ({ kind: 'p' as const, text }))
}

export const generalSettings = [
  ['OpenpilotEnabledToggle', 'Enable openpilot'],
  ['IsLdwEnabled', 'Lane departure warnings'],
  ['VoiceAlertsEnabled', 'Voice alerts'],
  ['DisengageOnAccelerator', 'Disengage on accelerator'],
  ['AlwaysOnDM', 'Always-on driver monitoring'],
  ['RecordFront', 'Record driver camera'],
  ['RecordAudio', 'Record audio'],
  ['IsMetric', 'Metric units'],
] as const

// Same choices as the device: 40 to 145 km/h in steps of 5 display units. Values are stored in km/h.
export const initialCruiseSpeedOptions = (metric: boolean, savedKph: number) => {
  const toDisplay = metric ? 1 : 0.621371
  const first = Math.round(40 * toDisplay)
  const last = Math.round(145 * toDisplay)
  const options: { value: number; label: string }[] = []
  for (let speed = first; speed <= last; speed += 5) options.push({ value: Math.round(speed / toDisplay), label: `${speed} ${metric ? 'km/h' : 'mph'}` })
  const saved = Number.isFinite(savedKph) ? savedKph : 40
  const value = options.reduce((best, option) => (Math.abs(option.value - saved) < Math.abs(best - saved) ? option.value : best), options[0].value)
  return { options, value }
}

/** VamOS settings. The device refuses changes while busy. */
export const systemDeveloperSettings = [
  ['SshEnabled', 'SSH'],
  ['PhysicalPasswordLogin', 'Default USB/UART passwords'],
] as const

/** Settings of the installed program. */
export const developerSettings = [
  ['JoystickDebugMode', 'Joystick debug'],
  ['LongitudinalManeuverMode', 'Longitudinal maneuver mode'],
  ['LateralManeuverMode', 'Lateral maneuver mode'],
  ['AlphaLongitudinalEnabled', 'Alpha longitudinal'],
  ['NavigationEnabled', 'Navigation (alpha)'],
  ['ShowDebugInfo', 'UI debug mode'],
] as const

/** ShareDrivingData: Asius may decrypt uploaded recordings for debugging. */
export const SHARE_DATA_DESCRIPTION = 'Lets Asius read your uploaded recordings.'
