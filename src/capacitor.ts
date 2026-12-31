import { Capacitor } from '@capacitor/core'

export const initCapacitor = async () => {
  if (!Capacitor.isNativePlatform()) return

  const [{ App }, { StatusBar, Style }, { nativeLinkPath }] = await Promise.all([
    import('@capacitor/app'),
    import('@capacitor/status-bar'),
    import('./native-link.ts'),
  ])

  // Make status bar transparent and overlay content
  const updateStatusBar = () => StatusBar.setStyle({ style: document.documentElement.dataset.theme === 'light' ? Style.Light : Style.Dark })
  void updateStatusBar()
  new MutationObserver(() => void updateStatusBar()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  StatusBar.setOverlaysWebView({ overlay: true })
  StatusBar.setBackgroundColor({ color: '#00000000' })

  // On iOS, shrink the app shell to visualViewport when the software keyboard opens
  // so Terminal and bottom inputs stay visible while the fixed header stays below the status bar.
  if (Capacitor.getPlatform() === 'ios' && window.visualViewport) {
    const vv = window.visualViewport
    const syncViewportHeight = () => {
      const keyboardOpen = window.innerHeight - vv.height > 80
      document.documentElement.style.setProperty('--app-height', keyboardOpen ? `${Math.round(vv.height)}px` : '100dvh')
      if (keyboardOpen) {
        const active = document.activeElement
        if (active instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(active.tagName) && !active.closest('.navigation-search')) {
          requestAnimationFrame(() => active.scrollIntoView({ block: 'center', behavior: 'smooth' }))
        }
      }
    }
    vv.addEventListener('resize', syncViewportHeight)
    window.addEventListener('focusin', (event) => {
      const target = event.target
      if (target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(target.tagName) && !target.closest('.navigation-search')) {
        setTimeout(() => target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 260)
      }
    })
  }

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
