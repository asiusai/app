import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { StatusBar, Style } from '@capacitor/status-bar'
import { nativeLinkPath } from './native-link.ts'

export const initCapacitor = async () => {
  if (!Capacitor.isNativePlatform()) return

  // Make status bar transparent and overlay content
  const updateStatusBar = () => StatusBar.setStyle({ style: document.documentElement.dataset.theme === 'light' ? Style.Light : Style.Dark })
  void updateStatusBar()
  new MutationObserver(() => void updateStatusBar()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  StatusBar.setOverlaysWebView({ overlay: true })
  StatusBar.setBackgroundColor({ color: '#00000000' })

  // Handle deep link when app is already running
  App.addListener('appUrlOpen', ({ url }) => {
    const path = nativeLinkPath(url)
    if (path) window.location.href = path
  })

  // Handle hardware/gesture back button using logical app hierarchy instead of raw WebView history
  App.addListener('backButton', () => {
    const event = new CustomEvent('asius:back', { cancelable: true })
    window.dispatchEvent(event)
    if (!event.defaultPrevented) {
      void App.minimizeApp().catch(() => App.exitApp())
    }
  })

  // Handle deep link on cold start
  const launchUrl = await App.getLaunchUrl()
  if (launchUrl?.url) {
    const path = nativeLinkPath(launchUrl.url)
    if (path) window.location.href = path
  }
}
