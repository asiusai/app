import { useEffect } from 'react'
import { ArrowRight } from 'lucide-react'
import { NetworkSettings } from './network-page.tsx'
import { Button } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'
import './onboarding.css'

type Session = Pick<AppSession, 'deviceControlsDisabled' | 'relayDeviceConnected' | 'status' | 'settings'>

/** First setup step, as on the comma four: the device needs internet to download its software. */
export function SetupWifi({ session, onContinue }: { session: Session; onContinue: () => void }) {
  const { networkState, refreshNetworkState } = session.settings
  const connected = session.status === 'connected'
  const online = connected && (networkState?.networkType === 'wifi' || networkState?.networkType === 'ethernet' || session.relayDeviceConnected)
  useEffect(() => {
    if (!connected) return
    void refreshNetworkState()
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshNetworkState()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [connected, refreshNetworkState])
  return (
    <section className="device-setup" aria-labelledby="setup-wifi-title">
      <div className="setup-content">
        <div className="setup-progress">
          <p className="setup-eyebrow">Setup</p>
          <ol aria-label="Step 1 of 2">
            <li className="is-done" />
            <li />
          </ol>
        </div>
        <header className="setup-header">
          <h1 id="setup-wifi-title">Connect to Wi-Fi</h1>
          <p className="setup-lead">The device downloads its software from the internet. Connect it to a Wi-Fi network.</p>
        </header>
        <NetworkSettings session={session} setup />
        {!connected ? (
          <p className="settings-hint" role="status">
            Connect to the device to continue.
          </p>
        ) : null}
        <div className="setup-footer">
          <Button variant="primary" className="w-full" disabled={!online} onClick={onContinue}>
            {online ? 'Continue' : connected ? 'Waiting for internet…' : 'Waiting for device…'}
            {online ? <ArrowRight size={18} aria-hidden="true" /> : null}
          </Button>
        </div>
      </div>
    </section>
  )
}
