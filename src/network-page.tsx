import { useEffect, useState } from 'react'
import { ArrowRight, Check, Copy, EthernetPort, ExternalLink, LoaderCircle, LockKeyhole, Plus, RadioTower, RefreshCw, Trash2, Unplug, Wifi, WifiHigh, WifiLow, X } from 'lucide-react'
import type { NetworkItem } from './app-state.ts'
import { AutosaveField, SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button, IconButton, SegmentedControl, ToggleRow } from './ui.tsx'
import { asBool, networkTypeName, meteredName, TailscaleIcon } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'
import './network-page.css'

export function NetworkSettings({ session }: { session: Pick<AppSession, 'deviceControlsDisabled' | 'params' | 'status' | 'settings'> }) {
  const { deviceControlsDisabled, params, status, settings } = session
  const { configureTailscale, copiedIp, copyNetworkIp, networkAction, networkBusy, networkError, networkIp, networkName, networkState, networkStateError, saveParams, setNetworkError, setNetworkStateError, tailscaleState, wiredNetwork } =
    settings
  const [joining, setJoining] = useState('')
  const [password, setPassword] = useState('')
  const [showAll, setShowAll] = useState(false)
  const networks = networkState?.networks ?? []
  const active = networks.find((network) => network.connected)
  const nearby = networks.filter((network) => !network.connected)
  const saved = nearby.filter((network) => network.saved)
  const available = nearby.filter((network) => !network.saved)
  const operation = networkState?.operation
  const pending = operation?.state === 'running' && !(operation.action === 'connect' && active?.ssid === operation.ssid)
  // Network usage changes show at once; only Wi-Fi joins and scans lock the page.
  const locked = deviceControlsDisabled || (!!networkBusy && !networkBusy.startsWith('metered-')) || pending
  const [meteredChoice, setMeteredChoice] = useState<string>()
  const metered = meteredName(networkState?.currentNetworkMetered)
  useEffect(() => {
    if (meteredChoice && metered === meteredChoice && !networkBusy.startsWith('metered-')) setMeteredChoice(undefined)
  }, [metered, meteredChoice, networkBusy])
  const connect = (ssid: string, password?: string) => networkAction(`connect-${ssid}`, 'connectNetwork', password === undefined ? { ssid } : { ssid, password })
  const choose = (network: NetworkItem) => {
    setPassword('')
    setNetworkError('')
    if (!network.saved && (network.passwordRequired ?? network.securityType !== 0)) {
      setJoining(network.ssid)
    } else {
      setJoining('')
      void connect(network.ssid)
    }
  }
  const networkRows = (items: NetworkItem[]) =>
    items.map((network) => {
      const Signal = network.strength >= 65 ? Wifi : network.strength >= 35 ? WifiHigh : WifiLow
      const connecting = network.connecting || networkBusy === `connect-${network.ssid}` || (pending && operation.action === 'connect' && operation.ssid === network.ssid)
      return (
        <div className="wifi-row" key={network.ssid}>
          <div className="flex items-center">
            <Button className="wifi-join" aria-label={`Connect to ${network.ssid}`} disabled={locked || network.connecting} onClick={() => choose(network)}>
              <Signal size={19} aria-label={`Signal ${network.strength}%`} />
              <span className="min-w-0 flex-1 truncate">{network.ssid}</span>
              {network.securityType !== 0 && <LockKeyhole size={13} aria-label="Secured" />}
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
        <section className="wifi-current" aria-label="Current connection">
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
            {active && (
              <IconButton label={`Disconnect from ${active.ssid}`} disabled={locked} onClick={() => void networkAction(`disconnect-${active.ssid}`, 'disconnectNetwork', { ssid: active.ssid })}>
                <Unplug size={17} />
              </IconButton>
            )}
          </div>
          {active && (
            <div className="wifi-usage">
              <SettingsField label="Network usage">
                <SegmentedControl
                  value={meteredChoice ?? metered}
                  disabled={locked}
                  onChange={(value) => {
                    setMeteredChoice(value)
                    void networkAction(`metered-${value}`, 'setCurrentNetworkMetered', { metered: value }).then((accepted) => {
                      if (!accepted) setMeteredChoice(undefined)
                    })
                  }}
                  options={[
                    { value: 'default', label: 'Default' },
                    { value: 'metered', label: 'Metered' },
                    { value: 'unmetered', label: 'Unmetered' },
                  ]}
                />
              </SettingsField>
            </div>
          )}
        </section>
        <section aria-label="Wi-Fi networks" className="wifi-networks">
          <div className="wifi-list-heading">
            <h2 className="settings-label">Wi-Fi networks</h2>
            <Button className="wifi-scan" onClick={() => void networkAction('refresh', 'refreshNetworks')} disabled={locked}>
              <RefreshCw size={15} className={networkBusy === 'refresh' ? 'animate-spin' : ''} />
              Scan
            </Button>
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
            <section>
              <h3>Saved</h3>
              <div className="wifi-list">{networkRows(saved)}</div>
            </section>
          )}
          {available.length > 0 && (
            <section>
              <h3>Available</h3>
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
            </section>
          )}
          {!nearby.length && <p className="text-sm text-[var(--sheet-muted)]">{!networkState ? 'Waiting for network status…' : 'No other networks in range.'}</p>}
        </section>

        {networkState?.capabilities?.hotspot ? (
          <section className="app-list">
            <ToggleRow className="mb-2" label="Hotspot" checked={Boolean(networkState?.tetheringActive)} disabled={locked} onChange={(enabled) => void networkAction('tethering', 'setTethering', { enabled })} />
            <div className="mb-4">
              <AutosaveField
                label="Hotspot password"
                type="password"
                autoComplete="new-password"
                value={networkState.tetheringPassword ?? ''}
                disabled={locked}
                onSave={async (password) => {
                  if (password.length < 8) throw new Error('Use at least 8 characters.')
                  if (!(await networkAction('tether-password', 'setTetheringPassword', { password }))) throw new Error('Could not update the hotspot password.')
                }}
              />
            </div>
          </section>
        ) : null}

        {networkState?.capabilities?.cellular ? (
          <section className="app-list">
            <div className="flex min-h-16 items-center gap-3 border-b border-[var(--sheet-border)]">
              <span className="grid size-10 place-items-center rounded-xl bg-[var(--sheet-raised)] text-[var(--sheet-muted)]">
                <RadioTower size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="settings-label">Cellular</h2>
                <p className="text-xs text-[var(--sheet-muted)]">{[2, 3, 4, 5].includes(Number(networkState?.networkType)) ? networkTypeName(networkState?.networkType) : 'Not active'}</p>
              </div>
            </div>
            {(
              [
                ['Roaming', 'gsmRoaming', 'GsmRoaming'],
                ['Metered', 'gsmMetered', 'GsmMetered'],
              ] as const
            ).map(([label, stateKey, paramKey]) => {
              const enabled = asBool(networkState?.[stateKey] ?? params[paramKey])
              return <ToggleRow key={label} className="min-h-13" label={label} checked={enabled} disabled={deviceControlsDisabled} onChange={(checked) => void saveParams({ [paramKey]: checked })} />
            })}
            <div className="my-3">
              <AutosaveField
                label="APN"
                value={String('GsmApn' in params ? (params.GsmApn ?? '') : (networkState.gsmApn ?? ''))}
                disabled={deviceControlsDisabled}
                onSave={async (apn) => {
                  if (!(await saveParams({ GsmApn: apn.trim() || null }))) throw new Error('Could not update the APN.')
                }}
              />
            </div>
          </section>
        ) : null}

        <section className="app-card">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-[var(--sheet-raised)] text-[var(--sheet-muted)]">
              <TailscaleIcon size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="settings-label">Tailscale</h2>
              <p className="truncate text-xs text-[var(--sheet-muted)]">{tailscaleState?.connected ? (tailscaleState.user ?? tailscaleState.dnsName ?? 'Connected') : tailscaleState?.authUrl ? 'Ready to authenticate' : 'Not connected'}</p>
            </div>
            {tailscaleState?.connected || tailscaleState?.authUrl ? (
              <Button
                aria-label={tailscaleState.connected ? 'Disconnect Tailscale' : 'Cancel Tailscale login'}
                className="grid size-9 shrink-0 place-items-center rounded-xl bg-red-500/10 text-red-400 active:bg-red-500/20"
                onClick={() => void configureTailscale(true)}
                disabled={locked}
              >
                <X size={18} />
              </Button>
            ) : (
              <Button aria-label="Create Tailscale login" className="grid size-9 place-items-center rounded-xl text-[var(--sheet-text)] active:bg-white/5" onClick={() => void configureTailscale(false)} disabled={locked}>
                <Plus size={19} />
              </Button>
            )}
            {tailscaleState?.authUrl && !tailscaleState.connected ? (
              <a aria-label="Open Tailscale login" className="grid size-9 place-items-center rounded-xl bg-[var(--sheet-text)] text-[var(--sheet-on-text)]" href={tailscaleState.authUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={17} />
              </a>
            ) : null}
          </div>
        </section>
      </div>
    </section>
  )
}
