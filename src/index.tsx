import { parseRouteLocation } from './route-location.ts'
import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, useLocation } from 'react-router'
import { type AppClient } from './app-client.ts'
import { initCapacitor } from './capacitor.ts'
import { systemThemeReady } from './system-theme.ts'
import { loadClient, resetClientIdentity } from './client-storage.ts'
import { DEMO_DEVICE_PUBLIC_KEY, demoInvitation } from './demo-device.ts'
import './index.css'
import './pwa.ts'
import { savedThemePreference, themeFromPreference, applyPageTheme } from './app-preferences.ts'
import { AppShell } from './app-shell.tsx'

const PublicRoute = lazy(() => import('./public-route.tsx').then(({ PublicRoute }) => ({ default: PublicRoute })))

void initCapacitor()
applyPageTheme(themeFromPreference(savedThemePreference()))

const App = () => {
  const location = useLocation()
  const [client, setClient] = useState<AppClient>()
  const [loadError, setLoadError] = useState('')
  const [resettingIdentity, setResettingIdentity] = useState(false)

  useEffect(() => {
    let alive = true
    void systemThemeReady
      .then(() => {
        applyPageTheme(themeFromPreference(savedThemePreference()))
        return loadClient()
      })
      .then(async (client) => {
        const fragment = new URLSearchParams(window.location.hash.slice(1))
        const demoRequested =
          window.location.pathname === '/pair/demo' || window.location.pathname.split('/')[1] === DEMO_DEVICE_PUBLIC_KEY || !!demoInvitation(fragment.get('token') ?? '') || fragment.get('share')?.split('.')[2] === DEMO_DEVICE_PUBLIC_KEY
        const active = demoRequested ? (await import('./demo-client.ts')).createDemoClient(client) : client
        if (alive) setClient(active)
      })
      .catch((error) => {
        if (alive) setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      alive = false
    }
  }, [])

  const loadingTheme = themeFromPreference(savedThemePreference())
  if (loadError)
    return (
      <div className="grid min-h-screen place-items-center p-6 text-sm" style={{ background: loadingTheme === 'dark' ? '#09090b' : '#f4f4f5' }}>
        <div className="max-w-sm space-y-4">
          <p className="text-red-500">Could not load the app identity: {loadError}</p>
          <p className="text-zinc-500">Resetting creates new app keys. You must pair your devices again.</p>
          <button
            className="rounded-[14px] bg-[#f2f4f3] px-4 py-3 font-semibold text-black disabled:opacity-50"
            disabled={resettingIdentity}
            onClick={async () => {
              if (!window.confirm('Reset app identity and remove paired devices?')) return
              setResettingIdentity(true)
              try {
                setClient(await resetClientIdentity())
                setLoadError('')
              } catch (error) {
                setLoadError(error instanceof Error ? error.message : String(error))
              } finally {
                setResettingIdentity(false)
              }
            }}
          >
            {resettingIdentity ? 'Resetting...' : 'Reset app identity'}
          </button>
        </div>
      </div>
    )
  if (!client) return <div className="min-h-screen" style={{ background: loadingTheme === 'dark' ? '#09090b' : '#f4f4f5' }} />

  const route = parseRouteLocation(location.pathname)
  if (route && !client.peers[route.owner])
    return (
      <Suspense fallback={<p role="status">Loading recording…</p>}>
        <PublicRoute appClient={client} key={`${route.owner}:${route.id}`} owner={route.owner} routeId={route.id} />
      </Suspense>
    )
  return <AppShell key={client.publicKey} client={client} onIdentityReset={setClient} />
}

createRoot(document.querySelector('#root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
