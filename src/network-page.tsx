import { useEffect, useState } from 'react'
import { ArrowRight, Check, Copy, EthernetPort, ExternalLink, LoaderCircle, LockKeyhole, Plus, RefreshCw, Trash2, Unplug, Wifi, WifiHigh, WifiLow, X } from 'lucide-react'
import type { NetworkMetered, WifiNetwork } from './device-methods.ts'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button, IconButton, Select } from './ui.tsx'
import { TailscaleIcon } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'
import './network-page.css'

/** Wi-Fi, network usage, and Tailscale. In device setup (`setup`), only the Wi-Fi part. */
export function NetworkSettings({ session, setup = false }: { session: Pick<AppSession, 'deviceControlsDisabled' | 'status' | 'settings'>; setup?: boolean }) {
  const { deviceControlsDisabled, status, settings } = session
  const { configureTailscale, copiedIp, copyNetworkIp, networkAction, networkBusy, networkError, networkIp, networkName, networkState, networkStateError, setNetworkError, setNetworkStateError, setTailscaleError, tailscaleError, tailscaleState, wiredNetwork } =
    settings
  const [joining, setJoining] = useState('')
  const [password, setPassword] = useState('')
  const [showAll, setShowAll] = useState(false)
  const networks = networkState?.networks ?? []
  const scanning = networkBusy === 'refresh' || (!networkState && !networkStateError)
  const active = networks.find((network) => network.connected)
  const nearby = networks.filter((network) => !network.connected)
  const saved = nearby.filter((network) => network.saved)
  const available = nearby.filter((network) => !network.saved)
  const operation = networkState?.operation
  const pending = operation?.state === 'running' && !(operation.action === 'connect' && active?.ssid === operation.ssid)
  // Network usage changes show at once; only Wi-Fi joins and scans lock the page.
  const locked = deviceControlsDisabled || (!!networkBusy && !networkBusy.startsWith('metered-')) || pending
  const [meteredChoice, setMeteredChoice] = useState<NetworkMetered>()
  const metered = networkState?.metered ?? 'default'
  useEffect(() => {
    if (meteredChoice && metered === meteredChoice && !networkBusy.startsWith('metered-')) setMeteredChoice(undefined)
  }, [metered, meteredChoice, networkBusy])
  const connect = (ssid: string, password?: string) => networkAction(`connect-${ssid}`, 'connectNetwork', password === undefined ? { ssid } : { ssid, password })
  const choose = (network: WifiNetwork) => {
    setPassword('')
    setNetworkError('')
    if (!network.saved && network.passwordRequired) {
      setJoining(network.ssid)
    } else {
      setJoining('')
      void connect(network.ssid)
    }
  }
  const networkRows = (items: WifiNetwork[]) =>
    items.map((network) => {
      const Signal = network.strength >= 65 ? Wifi : network.strength >= 35 ? WifiHigh : WifiLow
      const connecting = network.connecting || networkBusy === `connect-${network.ssid}` || (pending && operation.action === 'connect' && operation.ssid === network.ssid)
      return (
        <div className="wifi-row" key={network.ssid}>
          <div className="flex items-center">
            <Button className="wifi-join" aria-label={`Connect to ${network.ssid}`} disabled={locked || network.connecting} onClick={() => choose(network)}>
              <Signal size={19} aria-label={`Signal ${network.strength}%`} />
              <span className="min-w-0 flex-1 truncate">{network.ssid}</span>
              {network.secured && <LockKeyhole size={13} aria-label="Secured" />}
              {connecting ? <LoaderCircle size={16} className="animate-spin" /> : <ArrowRight size={16} />}
            </Button>
            {network.saved && (
              <IconButton
                label={`Forget ${network.ssid}`}
                disabled={locked}
                onClick={() => {
                  if (window.confirm(`Forget ${network.ssid} on this device?`)) void networkAction(`forget-${network.ssid}`, 'forgetNetwork', { ssid: network.ssid })
                }}
              >
                <Trash2 size={15} />
              </IconButton>
            )}
          </div>
          {joining === network.ssid && !network.saved && (
            <form
              className="wifi-password"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!locked && password && (await connect(network.ssid, password))) {
                  setJoining('')
                  setPassword('')
                }
              }}
            >
              <SettingsField label="Wi-Fi password" htmlFor="wifi-password">
                <SettingsInput id="wifi-password" autoFocus autoComplete="new-password" type="password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} />
              </SettingsField>
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={locked || !password}>
                  Connect
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setJoining('')
                    setPassword('')
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      )
    })
  return (
    <section className="device-settings-section" aria-label="Network settings">
      <div className="settings-page network-settings">
        <section className="wifi-card" aria-label="Wi-Fi">
          <div className="wifi-current-heading">
            <span className="wifi-current-icon">{wiredNetwork ? <EthernetPort size={23} /> : <Wifi size={23} />}</span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-semibold">{active?.ssid || networkName || 'Not connected'}</h2>
              {networkIp && (
                <Button className="wifi-ip" onClick={() => void copyNetworkIp()} title="Copy IP address">
                  {networkIp}
                  {copiedIp ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
                </Button>
              )}
            </div>
            {active && !setup && (
              <Select
                ariaLabel="Network usage"
                className="wifi-usage-select"
                value={meteredChoice ?? metered}
                disabled={locked}
                onChange={(value) => {
                  setMeteredChoice(value as NetworkMetered)
                  void networkAction(`metered-${value}`, 'setNetworkMetered', { metered: value }).then((accepted) => {
                    if (!accepted) setMeteredChoice(undefined)
                  })
                }}
                options={[
                  { value: 'default', label: 'Default' },
                  { value: 'metered', label: 'Metered' },
                  { value: 'unmetered', label: 'Unmetered' },
                ]}
              />
            )}
            {active && (
              <IconButton label={`Disconnect from ${active.ssid}`} disabled={locked} onClick={() => void networkAction(`disconnect-${active.ssid}`, 'disconnectNetwork', { ssid: active.ssid })}>
                <Unplug size={17} />
              </IconButton>
            )}
          </div>
          <div aria-label="Wi-Fi networks" className="wifi-networks">
            <div className="wifi-list-heading">
              <h3 className="settings-label">Wi-Fi networks</h3>
              {/* Spins while the first network list loads and while a scan runs. */}
              <IconButton className="wifi-scan" label={scanning ? 'Scanning for Wi-Fi networks' : 'Scan for Wi-Fi networks'} onClick={() => void networkAction('refresh', 'getNetworkState', { scan: true })} disabled={locked || scanning}>
                <RefreshCw size={17} className={scanning ? 'animate-spin' : ''} aria-hidden="true" />
              </IconButton>
            </div>
            {(networkError || networkStateError) && (
              <div className="wifi-feedback" role="alert">
                <span>{networkError || networkStateError}</span>
                <IconButton
                  label="Dismiss network error"
                  onClick={() => {
                    setNetworkError('')
                    setNetworkStateError('')
                  }}
                >
                  <X size={15} />
                </IconButton>
              </div>
            )}
            {pending && (
              <p className="wifi-operation" role="status">
                <LoaderCircle size={15} className="animate-spin" />
                {status !== 'connected' || networkStateError ? 'Waiting for the device…' : `${operation.action === 'connect' ? 'Connecting to' : operation.action === 'forget' ? 'Forgetting' : 'Disconnecting from'} ${operation.ssid}…`}
              </p>
            )}
            {saved.length > 0 && (
              <div className="wifi-group">
                {available.length > 0 && <h4>Saved</h4>}
                <div className="wifi-list">{networkRows(saved)}</div>
              </div>
            )}
            {available.length > 0 && (
              <div className="wifi-group">
                {saved.length > 0 && <h4>Available</h4>}
                <div className="wifi-list">{networkRows(showAll ? available : available.slice(0, 5))}</div>
                {available.length > 5 && (
                  <Button
                    className="wifi-more"
                    onClick={() => {
                      setShowAll(!showAll)
                      setJoining('')
                      setPassword('')
                    }}
                  >
                    {showAll ? 'Show fewer' : `Show all ${available.length} networks`}
                  </Button>
                )}
              </div>
            )}
            {!nearby.length && <p className="text-sm text-[var(--sheet-muted)]">{!networkState ? 'Waiting for network status…' : 'No other networks in range.'}</p>}
          </div>
        </section>

        {!setup && (
          <section className="app-card">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-[var(--sheet-raised)] text-[var(--sheet-muted)]">
                <TailscaleIcon size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="settings-label">Tailscale</h2>
                <p className="truncate text-xs text-[var(--sheet-muted)]">
                  {networkBusy === 'tailscale'
                    ? 'Starting Tailscale…'
                    : networkBusy === 'tailscale-disconnect'
                      ? 'Disconnecting…'
                      : tailscaleState?.connected
                        ? (tailscaleState.user ?? tailscaleState.dnsName ?? 'Connected')
                        : tailscaleState?.authUrl
                          ? 'Ready to authenticate'
                          : 'Not connected'}
                </p>
              </div>
              {tailscaleState?.connected || tailscaleState?.authUrl ? (
                <Button
                  aria-label={tailscaleState.connected ? 'Disconnect Tailscale' : 'Cancel Tailscale login'}
                  className="grid size-9 shrink-0 place-items-center rounded-xl bg-red-500/10 text-red-400 active:bg-red-500/20"
                  onClick={() => void configureTailscale(true)}
                  disabled={locked}
                >
                  {networkBusy === 'tailscale-disconnect' ? <LoaderCircle size={17} className="animate-spin" /> : <X size={18} />}
                </Button>
              ) : (
                <Button aria-label="Create Tailscale login" className="grid size-9 place-items-center rounded-xl text-[var(--sheet-text)] active:bg-white/5" onClick={() => void configureTailscale(false)} disabled={locked}>
                  {networkBusy === 'tailscale' ? <LoaderCircle size={17} className="animate-spin" /> : <Plus size={19} />}
                </Button>
              )}
              {tailscaleState?.authUrl && !tailscaleState.connected ? (
                <a aria-label="Open Tailscale login" className="grid size-9 place-items-center rounded-xl bg-[var(--sheet-text)] text-[var(--sheet-on-text)]" href={tailscaleState.authUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={17} />
                </a>
              ) : null}
            </div>
            {tailscaleError && (
              <div className="wifi-feedback mt-3" role="alert">
                <span>{tailscaleError}</span>
                <IconButton label="Dismiss Tailscale error" onClick={() => setTailscaleError?.('')}>
                  <X size={15} />
                </IconButton>
              </div>
            )}
          </section>
        )}
      </div>
    </section>
  )
}
