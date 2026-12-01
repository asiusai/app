import { useSyncExternalStore } from 'react'

// A negative browser hint is definitive; a positive one still needs an actual
// device/storage connection. Bluetooth availability is independent of this hint.
const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed)
  window.addEventListener('offline', changed)
  return () => {
    window.removeEventListener('online', changed)
    window.removeEventListener('offline', changed)
  }
}

export const useOnline = () =>
  useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  )
