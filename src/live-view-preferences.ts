import type { AthenaCamera } from './webrtc.ts'

export type LiveViewPreferences = { camera: AthenaCamera }
const key = (device: string) => `device-view:${device}`

export function readLiveViewPreferences(device: string): LiveViewPreferences {
  try {
    const value = JSON.parse(localStorage.getItem(key(device)) ?? '{}')
    return { camera: ['road', 'wideRoad', 'driver'].includes(value?.camera) ? value.camera : 'road' }
  } catch {
    return { camera: 'road' }
  }
}

export function saveLiveViewPreferences(device: string, value: Partial<LiveViewPreferences>) {
  try {
    localStorage.setItem(key(device), JSON.stringify({ ...readLiveViewPreferences(device), ...value }))
  } catch {}
}
