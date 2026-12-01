import { useMemo, useState, useSyncExternalStore } from 'react'

const eventName = 'asius-demo-preservation'
const storageKey = (owner: string) => `asius.demo.preserved.${owner}`
function subscribe(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(eventName, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(eventName, listener)
  }
}
function read(owner: string) {
  try {
    return localStorage.getItem(storageKey(owner)) ?? '[]'
  } catch {
    return '[]'
  }
}
function parse(value: string): string[] {
  try {
    const ids: unknown = JSON.parse(value)
    return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]{3,160}$/.test(id)))] : []
  } catch {
    return []
  }
}

export function useDemoRoutePreservation(owner: string) {
  const saved = useSyncExternalStore(
    subscribe,
    () => read(owner),
    () => '[]',
  )
  const ids = useMemo(() => parse(saved), [saved])
  const [error, setError] = useState('')
  return {
    ids,
    error,
    toggle: (id: string) => {
      const next = new Set(parse(read(owner)))
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(storageKey(owner), JSON.stringify([...next]))
        setError('')
        window.dispatchEvent(new Event(eventName))
      } catch {
        setError('Could not preserve this demo route.')
      }
    },
  }
}
