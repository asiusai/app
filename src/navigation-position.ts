import { Coordinates } from './navigation-api.ts'

const key = (device: string) => `asius-navigation-position:${device}`

export function clearNavigationPosition(device: string) {
  localStorage.removeItem(key(device))
}

export function readNavigationPosition(device: string): Coordinates | undefined {
  try {
    const result = Coordinates.safeParse(JSON.parse(localStorage.getItem(key(device)) || 'null'))
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

export function saveNavigationPosition(device: string, position: Coordinates) {
  try {
    localStorage.setItem(key(device), JSON.stringify(Coordinates.parse(position)))
  } catch {
    // Storage may be unavailable. The current session still retains its last fix.
  }
}
