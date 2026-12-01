import { afterEach, expect, test } from 'bun:test'
import { readLiveViewPreferences, saveLiveViewPreferences } from './live-view-preferences.ts'

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('camera choices persist for each device and tolerate invalid storage', () => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) } })
  expect(readLiveViewPreferences('a')).toEqual({ camera: 'road' })
  saveLiveViewPreferences('a', { camera: 'driver' })
  expect(readLiveViewPreferences('a')).toEqual({ camera: 'driver' })
  expect(readLiveViewPreferences('b')).toEqual({ camera: 'road' })
  storage.set('device-view:a', '{"live":true,"camera":"wideRoad"}')
  expect(readLiveViewPreferences('a')).toEqual({ camera: 'wideRoad' })
  storage.set('device-view:a', '{bad')
  expect(readLiveViewPreferences('a')).toEqual({ camera: 'road' })
  storage.set('device-view:a', '{"live":"true","camera":"missing"}')
  expect(readLiveViewPreferences('a')).toEqual({ camera: 'road' })
})
