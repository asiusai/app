import { parseRouteLocation } from './route-location.ts'
export type Mode = 'cabana' | 'overview' | 'routes' | 'controls' | 'device-settings' | 'network' | 'software' | 'params' | 'developer' | 'access' | 'access-share' | 'ssh' | 'pair' | 'authorize' | 'app-settings'

export function devicePagePath(device: string, mode: Mode) {
  if (mode === 'pair') return '/pair'
  if (mode === 'authorize') return '/authorize'
  if (!device) return mode === 'app-settings' ? '/settings' : '/'
  const section = mode === 'overview' ? '' : mode === 'ssh' ? '/terminal' : mode === 'device-settings' ? '/settings' : `/${mode}`
  return `/${device}${section}`
}

export const modeFromPath = (pathname: string, search = ''): Mode => {
  if (parseRouteLocation(pathname)) {
    const tab = new URLSearchParams(search).get('tab')
    return tab && ['device-settings', 'controls', 'network', 'access', 'access-share', 'software', 'developer', 'params', 'ssh', 'cabana', 'app-settings'].includes(tab) ? (tab as Mode) : 'routes'
  }
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] === 'pair') return 'pair'
  if (parts[0] === 'authorize') return 'authorize'
  if (parts[0] === 'settings' && parts.length === 1) return 'app-settings'
  const section = parts[1] === 'settings' && parts[2] ? parts[2] : parts[1]
  const normalizedSection = ({ pairing: 'pair', general: 'controls', terminal: 'ssh', settings: 'device-settings' } as Record<string, string>)[section ?? ''] ?? section
  return (['cabana', 'routes', 'device-settings', 'controls', 'network', 'software', 'params', 'developer', 'access', 'access-share', 'ssh', 'pair', 'app-settings'] as const).includes(normalizedSection as any)
    ? (normalizedSection as Mode)
    : 'overview'
}
