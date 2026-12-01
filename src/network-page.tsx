import { Check, Copy, EthernetPort, ExternalLink, LoaderCircle, LockKeyhole, Plus, RadioTower, RefreshCw, SlidersHorizontal, Trash2, Unplug, Wifi, X } from 'lucide-react'
import { Button, SegmentedControl, Switch, ToggleRow } from './ui.tsx'
import { asBool, networkTypeName, meteredName, TailscaleIcon } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'

export function NetworkSettings({ session }: { session: Pick<AppSession, 'deviceControlsDisabled' | 'params' | 'status' | 'settings'> }) {
  const { deviceControlsDisabled, params, status, settings } = session
  const {
    apnInput,
    configureTailscale,
    copiedIp,
    copyNetworkIp,
    networkAction,
    networkBusy,
    networkError,
    networkIp,
    networkName,
    networkPassword,
    networkState,
    networkStateError,
    networksOpen,
    saveParams,
    selectedNetwork,
    setApnInput,
    setNetworkError,
    setNetworkPassword,
    setNetworkStateError,
    setNetworksOpen,
    setSelectedNetwork,
    setTetheringPasswordInput,
    tailscaleState,
    tetheringPasswordInput,
    wiredNetwork,
  } = settings
  return (
    <section className="device-settings-section" aria-label="Network settings">
      <div className="grid gap-7">
        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.045] p-4 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-2xl bg-zinc-800 text-blue-400">{wiredNetwork ? <EthernetPort size={21} /> : <Wifi size={21} />}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{networkName || 'Not connected'}</div>
              {networkIp ? (
                <Button className="mt-0.5 flex max-w-full items-center gap-1.5 text-left text-sm text-zinc-500 active:text-zinc-300" onClick={() => void copyNetworkIp()} title="Copy IP address">
                  <span className="truncate">{networkIp}</span>
                  {copiedIp ? <Check size={13} className="shrink-0 text-emerald-400" /> : <Copy size={13} className="shrink-0" />}
                </Button>
              ) : null}
            </div>
            <Button
              className="flex h-10 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.025] px-3 text-sm font-medium text-zinc-400 active:bg-white/[0.07]"
              aria-label="Edit Wi-Fi networks"
              aria-expanded={networksOpen}
              onClick={() => setNetworksOpen(!networksOpen)}
            >
              {networksOpen ? <X size={16} /> : <SlidersHorizontal size={16} />} {networksOpen ? 'Done' : 'Edit'}
            </Button>
          </div>
          <SegmentedControl
            className="mt-4"
            value={meteredName(networkState?.currentNetworkMetered)}
            disabled={deviceControlsDisabled || !!networkBusy}
            onChange={(value) => void networkAction(`metered-${value}`, 'setCurrentNetworkMetered', { metered: value })}
            options={(['default', 'metered', 'unmetered'] as const).map((value) => ({
              value,
              label: value[0].toUpperCase() + value.slice(1),
            }))}
          />
        </section>

        {networksOpen ? (
          <div className="grid gap-5">
            {networkError || networkStateError ? (
              <div className="flex items-start gap-3 rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2.5 text-sm text-red-300" role="alert">
                <span className="min-w-0 flex-1">{networkError || networkStateError}</span>
                <Button
                  aria-label="Dismiss network error"
                  className="shrink-0 text-red-300/70"
                  onClick={() => {
                    setNetworkError('')
                    setNetworkStateError('')
                  }}
                >
                  <X size={16} />
                </Button>
              </div>
            ) : null}
            {networkState?.operation?.state === 'running' && !(networkState.operation.action === 'connect' && networkState.wifi?.status === 2 && networkState.wifi.ssid === networkState.operation.ssid) ? (
              <div className="flex items-center gap-2 rounded-xl bg-blue-500/10 px-3 py-2.5 text-sm text-blue-300">
                <LoaderCircle size={16} className="animate-spin" />
                <span className="truncate">
                  {status !== 'connected' || networkStateError
                    ? 'Waiting for the device to confirm Wi-Fi status…'
                    : `${networkState.operation.action === 'connect' ? 'Connecting to' : networkState.operation.action === 'forget' ? 'Forgetting' : 'Disconnecting from'} ${networkState.operation.ssid}…`}
                </span>
              </div>
            ) : null}
            <div className="flex justify-end">
              <Button className="flex items-center gap-1.5 py-2 text-sm font-medium text-blue-400" onClick={() => void networkAction('refresh', 'refreshNetworks')} disabled={deviceControlsDisabled || !!networkBusy}>
                <RefreshCw size={16} className={networkBusy === 'refresh' ? 'animate-spin' : ''} /> Scan
              </Button>
            </div>
            <section className="overflow-hidden">
              {(networkState?.networks ?? []).map((network) => (
                <div key={network.ssid} className="flex min-h-16 items-center border-b border-white/[0.08] last:border-b-0">
                  <Button
                    className="flex min-h-16 min-w-0 flex-1 items-center gap-3 px-1 text-left active:bg-white/[0.03] disabled:opacity-60"
                    onClick={() => {
                      if (network.connected) return
                      if (network.passwordRequired ?? (network.securityType !== 0 && !network.saved)) {
                        setNetworkError('')
                        setNetworkPassword('')
                        setSelectedNetwork(network)
                      } else {
                        void networkAction(`connect-${network.ssid}`, 'connectNetwork', { ssid: network.ssid })
                      }
                    }}
                    disabled={deviceControlsDisabled || !!networkBusy || network.connecting}
                  >
                    <Wifi size={18} className={network.connected ? 'text-blue-400' : 'text-zinc-500'} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{network.ssid}</span>
                      <span className="block text-xs text-zinc-600">{network.connected ? 'Connected' : network.saved ? 'Saved' : 'Available'}</span>
                    </span>
                    {network.securityType !== 0 ? <LockKeyhole size={14} className="text-zinc-600" /> : null}
                    <span className="text-xs text-zinc-600">{network.strength}%</span>
                    {network.connecting ? <LoaderCircle size={17} className="animate-spin text-blue-400" /> : network.connected ? <Check size={17} className="text-blue-400" /> : null}
                  </Button>
                  {network.connected ? (
                    <Button
                      aria-label={`Disconnect from ${network.ssid}`}
                      title={`Disconnect from ${network.ssid}`}
                      className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-500 active:bg-white/[0.05] active:text-zinc-300"
                      onClick={() => void networkAction(`disconnect-${network.ssid}`, 'disconnectNetwork', { ssid: network.ssid })}
                      disabled={deviceControlsDisabled || !!networkBusy}
                    >
                      <Unplug size={17} />
                    </Button>
                  ) : network.saved ? (
                    <Button
                      aria-label={`Forget ${network.ssid}`}
                      title={`Forget ${network.ssid}`}
                      className="grid size-11 shrink-0 place-items-center rounded-xl text-zinc-600 active:bg-red-500/10 active:text-red-400"
                      onClick={() => void networkAction(`forget-${network.ssid}`, 'forgetNetwork', { ssid: network.ssid })}
                      disabled={deviceControlsDisabled || !!networkBusy}
                    >
                      <Trash2 size={17} />
                    </Button>
                  ) : null}
                </div>
              ))}
              {!networkState?.networks?.length ? <p className="py-8 text-center text-sm text-zinc-500">Tap Scan to find networks.</p> : null}
            </section>
            {selectedNetwork ? (
              <>
                <Button aria-label="Close password prompt" className="fixed inset-0 z-40 cursor-default bg-black/45 backdrop-blur-sm" onClick={() => setSelectedNetwork(undefined)} />
                <form
                  className="fixed inset-x-3 bottom-3 z-50 mx-auto grid max-w-lg gap-4 rounded-2xl border border-white/[0.1] bg-zinc-900 p-4 shadow-2xl"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void networkAction(`connect-${selectedNetwork.ssid}`, 'connectNetwork', {
                      ssid: selectedNetwork.ssid,
                      password: networkPassword,
                    }).then((accepted) => {
                      if (accepted) setSelectedNetwork(undefined)
                    })
                  }}
                >
                  <div>
                    <h2 className="truncate font-semibold">{selectedNetwork.ssid}</h2>
                    <p className="mt-1 text-sm text-zinc-500">Enter the network password.</p>
                    {networkError ? <p className="mt-2 text-sm text-red-400">{networkError}</p> : null}
                  </div>
                  <input
                    autoFocus
                    className="min-h-12 rounded-xl border border-white/10 px-3 text-sm outline-none"
                    type="password"
                    placeholder="Password"
                    value={networkPassword}
                    onChange={(event) => setNetworkPassword(event.target.value)}
                    disabled={deviceControlsDisabled}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Button type="button" className="min-h-11 rounded-xl border border-white/[0.1] text-sm font-medium" onClick={() => setSelectedNetwork(undefined)}>
                      Cancel
                    </Button>
                    <Button type="submit" className="min-h-11 rounded-xl bg-blue-500 text-sm font-medium text-white disabled:opacity-40" disabled={deviceControlsDisabled || !networkPassword}>
                      Connect
                    </Button>
                  </div>
                </form>
              </>
            ) : null}
          </div>
        ) : null}

        {networkState?.capabilities?.hotspot ? (
          <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.035] px-4">
            <div
              onClick={() => {
                if (!deviceControlsDisabled && !networkBusy) void networkAction('tethering', 'setTethering', { enabled: !networkState?.tetheringActive })
              }}
              aria-disabled={deviceControlsDisabled}
              className={`flex min-h-16 w-full items-center gap-3 text-left transition-colors ${deviceControlsDisabled ? 'cursor-not-allowed text-zinc-500' : 'cursor-pointer'}`}
            >
              <span className="grid size-10 place-items-center rounded-xl bg-zinc-800 text-zinc-400">
                <Wifi size={18} />
              </span>
              <span className="flex-1 font-medium">Hotspot</span>
              <Switch checked={Boolean(networkState?.tetheringActive)} disabled={deviceControlsDisabled || !!networkBusy} onChange={(enabled) => void networkAction('tethering', 'setTethering', { enabled })} />
            </div>
            <div className="app-input-group mb-4 flex h-12 items-center overflow-hidden rounded-xl border border-white/[0.08] transition-colors">
              <input
                className="h-full min-w-0 flex-1 px-3 !bg-transparent text-sm outline-none placeholder:text-zinc-600 disabled:cursor-not-allowed"
                type="password"
                placeholder="Hotspot password"
                value={tetheringPasswordInput}
                onChange={(event) => setTetheringPasswordInput(event.target.value)}
                disabled={deviceControlsDisabled}
              />
              <Button
                className="h-7 border-l border-white/[0.08] px-4 text-sm font-medium text-blue-400 disabled:text-zinc-700"
                onClick={() => void networkAction('tether-password', 'setTetheringPassword', { password: tetheringPasswordInput })}
                disabled={deviceControlsDisabled || !!networkBusy || tetheringPasswordInput.length < 8}
              >
                Save
              </Button>
            </div>
          </section>
        ) : null}

        {networkState?.capabilities?.cellular ? (
          <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.035] px-4">
            <div className="flex min-h-16 items-center gap-3 border-b border-white/[0.07]">
              <span className="grid size-10 place-items-center rounded-xl bg-zinc-800 text-zinc-400">
                <RadioTower size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-medium">Cellular</h2>
                <p className="text-xs text-zinc-500">{[2, 3, 4, 5].includes(Number(networkState?.networkType)) ? networkTypeName(networkState?.networkType) : 'Not active'}</p>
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
            <div className="app-input-group my-3 flex h-12 items-center overflow-hidden rounded-xl border border-white/[0.08] transition-colors">
              <input
                className="h-full min-w-0 flex-1 px-3 !bg-transparent text-sm outline-none placeholder:text-zinc-600 disabled:cursor-not-allowed"
                placeholder="APN"
                value={apnInput}
                onChange={(event) => setApnInput(event.target.value)}
                disabled={deviceControlsDisabled}
              />
              <Button className="h-7 border-l border-white/[0.08] px-4 text-sm font-medium text-blue-400" onClick={() => void saveParams({ GsmApn: apnInput.trim() || null })} disabled={deviceControlsDisabled}>
                Save
              </Button>
            </div>
          </section>
        ) : null}

        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.035] p-3">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-zinc-800 text-zinc-300">
              <TailscaleIcon size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="font-medium">Tailscale</h2>
              <p className="truncate text-xs text-zinc-500">{tailscaleState?.connected ? (tailscaleState.user ?? tailscaleState.dnsName ?? 'Connected') : tailscaleState?.authUrl ? 'Ready to authenticate' : 'Not connected'}</p>
            </div>
            {tailscaleState?.connected || tailscaleState?.authUrl ? (
              <Button
                aria-label={tailscaleState.connected ? 'Disconnect Tailscale' : 'Cancel Tailscale login'}
                className="grid size-9 shrink-0 place-items-center rounded-xl bg-red-500/10 text-red-400 active:bg-red-500/20"
                onClick={() => void configureTailscale(true)}
                disabled={deviceControlsDisabled || !!networkBusy}
              >
                <X size={18} />
              </Button>
            ) : (
              <Button
                aria-label="Create Tailscale login"
                className="grid size-9 place-items-center rounded-xl text-blue-400 active:bg-white/5"
                onClick={() => void configureTailscale(false)}
                disabled={deviceControlsDisabled || !!networkBusy}
              >
                <Plus size={19} />
              </Button>
            )}
            {tailscaleState?.authUrl && !tailscaleState.connected ? (
              <a aria-label="Open Tailscale login" className="grid size-9 place-items-center rounded-xl bg-blue-500 text-white" href={tailscaleState.authUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={17} />
              </a>
            ) : null}
          </div>
        </section>
      </div>
    </section>
  )
}
