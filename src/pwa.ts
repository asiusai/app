import { Capacitor } from '@capacitor/core'
import { registerSW } from 'virtual:pwa-register'
import { createModuleRecovery } from './module-recovery.ts'

const recoverModule = createModuleRecovery(import.meta.url, {
  online: () => navigator.onLine,
  storage: {
    getItem: (key) => sessionStorage.getItem(key),
    setItem: (key, value) => sessionStorage.setItem(key, value),
  },
  reload: () => window.location.reload(),
})

window.addEventListener('vite:preloadError', (event) => {
  if (recoverModule()) event.preventDefault()
})

const intervalMS = 5 * 60 * 1000

const updateRegistration = async (swUrl: string, registration: ServiceWorkerRegistration) => {
  if (registration.installing || !navigator.onLine) return
  const response = await fetch(swUrl, {
    cache: 'no-store',
    headers: { 'cache-control': 'no-cache' },
  })
  if (response.status === 200) await registration.update()
}

if (!Capacitor.isNativePlatform())
  registerSW({
    immediate: true,
    onRegisteredSW(swUrl: string, r?: ServiceWorkerRegistration) {
      if (!r) return
      const check = () => void updateRegistration(swUrl, r).catch(() => {})
      check()
      setInterval(check, intervalMS)
    },
  })
