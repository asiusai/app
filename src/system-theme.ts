import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useSyncExternalStore } from 'react'

const android = Capacitor.getPlatform() === 'android'
const media = window.matchMedia('(prefers-color-scheme: dark)')
const Appearance = registerPlugin<{
  getSystemTheme(): Promise<{ dark: boolean }>
  addListener(event: 'change', listener: (theme: { dark: boolean }) => void): Promise<PluginListenerHandle>
}>('Appearance')
// Match the launch background until Android supplies its first configuration.
let dark = android ? true : media.matches
const listeners = new Set<() => void>()
const update = (next: boolean) => {
  if (dark === next) return
  dark = next
  for (const listener of listeners) listener()
}

// Android WebView media queries can disagree with the OS theme. Listen to
// native configuration changes instead; CSS and browser chrome are outputs.
// The bridge runs calls in order, so the listener exists before the first read. Both start at once.
export const systemThemeReady = android
  ? Promise.all([Appearance.addListener('change', ({ dark }) => update(dark)), Appearance.getSystemTheme().then(({ dark }) => update(dark))]).then(() => undefined)
  : Promise.resolve()
if (!android) media.addEventListener('change', (event) => update(event.matches))

export const systemIsDark = () => dark
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const useSystemDark = () => useSyncExternalStore(subscribe, systemIsDark)
