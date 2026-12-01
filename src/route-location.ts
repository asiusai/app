import { useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router'

export type RouteClip = { start?: number; end?: number }
const sections = new Set(['navigate', 'cabana', 'routes', 'network', 'software', 'params', 'controls', 'access', 'access-scan', 'access-qr', 'developer', 'terminal', 'settings', 'app-settings', 'video', 'pair'])
const seconds = (value?: string) => (value && /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : undefined)
export function parseRouteLocation(pathname: string) {
  const [owner, id, startValue, endValue] = pathname.split('/').filter(Boolean)
  if (!owner || !id || !/^[A-Za-z0-9._-]{3,160}$/.test(id) || owner === 'pair' || sections.has(id)) return undefined
  const start = seconds(startValue)
  const end = seconds(endValue)
  return { owner, id, start, end: end !== undefined && end > (start ?? 0) ? end : undefined }
}
export function routePath(owner: string, id: string, clip: RouteClip = {}) {
  const requestedStart = Math.max(0, clip.start ?? 0)
  const start = Math.round(requestedStart)
  const end = clip.end !== undefined && clip.end > requestedStart ? Math.max(start + 1, Math.round(clip.end)) : undefined
  return `/${encodeURIComponent(owner)}/${encodeURIComponent(id)}${start || end !== undefined ? `/${start}` : ''}${end !== undefined ? `/${end}` : ''}`
}
const modeEvent = 'asius-route-mode'
function subscribeMode(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(modeEvent, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(modeEvent, listener)
  }
}
export const routeModeKey = (owner: string, id: string) => `asius.route.cabana.${owner}.${id}`
function readMode(key: string) {
  try {
    return localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}
export function useRouteLocation(owner: string) {
  const location = useLocation()
  const navigate = useNavigate()
  const selected = parseRouteLocation(location.pathname)
  const key = routeModeKey(owner, selected?.owner === owner ? selected.id : '')
  const cabana = useSyncExternalStore(
    subscribeMode,
    () => readMode(key),
    () => false,
  )
  const clip: RouteClip = { start: selected?.start, end: selected?.end }
  return {
    id: selected?.owner === owner ? selected.id : '',
    clip,
    cabana,
    setCabana: (active: boolean) => {
      if (!selected || selected.owner !== owner) return
      if (active) localStorage.setItem(key, 'true')
      else localStorage.removeItem(key)
      window.dispatchEvent(new Event(modeEvent))
    },
    choose: (id: string) => navigate(routePath(owner, id)),
    close: () => navigate(`/${owner}/routes`),
    setClip: (clip: RouteClip) => {
      if (selected) navigate(`${routePath(owner, selected.id, clip)}${location.search}`, { replace: true })
    },
  }
}
