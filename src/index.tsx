import { parseRouteLocation } from './route-location.ts'
import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, useLocation, useNavigate } from 'react-router'
import { type AppClient } from './app-client.ts'
import { initCapacitor } from './capacitor.ts'
import { systemThemeReady } from './system-theme.ts'
import { loadClient, resetClientIdentity } from './client-storage.ts'
import { createDemoInvitation, DEMO_DEVICE_PUBLIC_KEY, demoRequested } from './demo/identity.ts'
import './index.css'
import './pwa.ts'
import { savedThemePreference, themeFromPreference, applyPageTheme } from './app-preferences.ts'

const AppShell = lazy(() => import('./app-shell.tsx').then(({ AppShell }) => ({ default: AppShell })))
// Fetch the shell while the theme and identity load. A shared recording link does not need it.
if (!parseRouteLocation(window.location.pathname)) void import('./app-shell.tsx').catch(() => {})
const PublicRoute = lazy(() => import('./public-route.tsx').then(({ PublicRoute }) => ({ default: PublicRoute })))

void initCapacitor()
applyPageTheme(themeFromPreference(savedThemePreference()))

const App = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const [client, setClient] = useState<AppClient>()
  const [demoActive, setDemoActive] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [resettingIdentity, setResettingIdentity] = useState(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: the client loads once; navigate only opens the demo device
  useEffect(() => {
    let alive = true
    // The native theme and the identity load in parallel.
    void Promise.all([systemThemeReady.then(() => applyPageTheme(themeFromPreference(savedThemePreference()))), loadClient()])
      .then(async ([, client]) => {
        const demo = demoRequested(window.location)
        const active = demo ? (await import('./demo/client.ts')).createDemoClient(client) : client
        if (!alive) return
        setClient(active)
        setDemoActive(demo)
        // The demo link opens the demo device like a paired device.
        if (demo && window.location.pathname === '/pair/demo') navigate(`/${DEMO_DEVICE_PUBLIC_KEY}`, { replace: true })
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
  // The demo device pairs again like a device in Bluetooth pairing mode, also after a factory reset.
  const startDemo = async () => {
    if (!demoActive) return window.location.assign('/pair/demo')
    await client.pair(createDemoInvitation())
    navigate(`/${DEMO_DEVICE_PUBLIC_KEY}`)
  }
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: loadingTheme === 'dark' ? '#09090b' : '#f4f4f5' }} />}>
      <AppShell key={client.publicKey} client={client} onIdentityReset={setClient} onDemo={() => void startDemo()} />
    </Suspense>
  )
}

createRoot(document.querySelector('#root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
