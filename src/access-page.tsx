import { Check, Copy, KeyRound, LoaderCircle, ScanLine } from 'lucide-react'
import { useState } from 'react'
import { expiryTimestamp, PermissionsPicker, type ExpiryPreset } from './access-roles.tsx'
import { generateAgentKey } from './agent-token.ts'
import type { AppPeer } from './app-client.ts'
import { peerDisplayName } from './app-state.ts'
import { AuthorizedApps } from './authorized-apps.tsx'
import { READ_PERMISSIONS, type PeerPermissions } from './device-methods.ts'
import type { ScreenPairingRequest } from './screen-pairing.ts'
import { ApproveScreen } from './screen-pairing-ui.tsx'
import { serverUrls } from './server-urls.ts'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button, Select } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'

function CreateAgentKey({
  device,
  disabled,
  callMethod,
  onCreated,
}: {
  device: string
  disabled: boolean
  callMethod: (method: string, params?: unknown) => Promise<unknown>
  onCreated: () => void
}) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('AI agent')
  const [permissions, setPermissions] = useState<PeerPermissions>(READ_PERMISSIONS)
  const [expiry, setExpiry] = useState<ExpiryPreset>('never')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [createdToken, setCreatedToken] = useState('')
  const [copied, setCopied] = useState<'token' | 'url' | null>(null)
  const mcpUrl = `${(serverUrls.api || 'https://api.asius.ai').replace(/\/$/, '')}/mcp`

  const copy = async (kind: 'token' | 'url', value: string) => {
    await navigator.clipboard.writeText(value)
    setCopied(kind)
    window.setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 2000)
  }

  const create = async () => {
    if (busy || disabled) return
    setBusy(true)
    setError('')
    try {
      const generated = await generateAgentKey(device, {
        apiHost: serverUrls.api || undefined,
        storageHost: serverUrls.storage || undefined,
      })
      const expiresAt = expiryTimestamp(expiry)
      await callMethod('setAuthorizedPeer', {
        publicKey: generated.publicKey,
        storagePublicKey: generated.storagePublicKey,
        label: (label.trim() || 'AI agent').slice(0, 80),
        permissions,
        ...(expiresAt !== null ? { expiresAt } : {}),
      })
      setCreatedToken(generated.token)
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <Button
        variant="secondary"
        className="w-full"
        disabled={disabled}
        onClick={() => {
          setOpen(true)
          setCreatedToken('')
          setError('')
          setExpiry('never')
        }}
      >
        <KeyRound size={18} /> Create agent key
      </Button>
    )
  }

  return (
    <section aria-label="Create agent key" className="app-card sm:col-span-2">
      <div className="flex items-center justify-between">
        <h3 className="text-[15px] font-semibold">Create agent key</h3>
        <Button
          variant="plain"
          className="text-xs font-medium text-(--sheet-muted) hover:text-(--sheet-text)"
          onClick={() => {
            setOpen(false)
            setCreatedToken('')
            setError('')
          }}
        >
          Close
        </Button>
      </div>
      {createdToken ? (
        <div className="grid gap-3">
          <p className="settings-hint text-[13px]">Copy this token now. It holds the agent’s private key and is not saved on the device or server. Use it as a Bearer token for MCP.</p>
          <SettingsField label="MCP URL">
            <div className="flex gap-2">
              <SettingsInput readOnly value={mcpUrl} aria-label="MCP URL" />
              <Button variant="secondary" className="shrink-0" onClick={() => void copy('url', mcpUrl)}>
                {copied === 'url' ? <Check size={16} /> : <Copy size={16} />}
              </Button>
            </div>
          </SettingsField>
          <SettingsField label="Bearer token">
            <div className="flex gap-2">
              <SettingsInput readOnly value={createdToken} aria-label="Agent Bearer token" />
              <Button variant="secondary" className="shrink-0" onClick={() => void copy('token', createdToken)}>
                {copied === 'token' ? <Check size={16} /> : <Copy size={16} />}
              </Button>
            </div>
          </SettingsField>
        </div>
      ) : (
        <div className="grid gap-4">
          <p className="settings-hint text-[13px]">
            For web interfaces (Gemini, Claude, ChatGPT), add <code>{mcpUrl}</code> directly to sign in with OAuth. Create a key here for CLI tools or scripts.
          </p>
          <SettingsField label="Agent name">
            <SettingsInput aria-label="Agent name" value={label} maxLength={80} disabled={busy} onChange={(e) => setLabel(e.target.value)} placeholder="AI agent" />
          </SettingsField>
          <SettingsField label="Access">
            <PermissionsPicker variant="inset" value={permissions} onChange={setPermissions} expiry={expiry} onExpiryChange={setExpiry} disabled={busy} />
          </SettingsField>
          {error ? (
            <p role="alert" className="app-notice is-error">
              {error}
            </p>
          ) : null}
          <Button variant="primary" className="w-full" disabled={busy || disabled} onClick={() => void create()}>
            {busy ? <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> : <KeyRound size={18} aria-hidden="true" />}
            {busy ? 'Creating…' : 'Create key'}
          </Button>
        </div>
      )}
    </section>
  )
}

export function AccessSettings({
  session,
}: {
  session: Pick<
    AppSession,
    'accessVersion' | 'setAccessVersion' | 'callMethod' | 'client' | 'refreshCapabilities' | 'confirmForgetDevice' | 'forgetDevice' | 'forgetDeviceBusy' | 'forgetDeviceConfirming' | 'forgetDeviceError' | 'setForgetDeviceConfirming' | 'status' | 'deviceBusy' | 'to' | 'setMode'
  >
}) {
  const { accessVersion, setAccessVersion, callMethod, client, confirmForgetDevice, forgetDevice, forgetDeviceBusy, forgetDeviceConfirming, forgetDeviceError, setForgetDeviceConfirming, status, deviceBusy, to } = session
  return (
    <div className="settings-page">
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="secondary" className="w-full" onClick={() => session.setMode('access-share')}>
          <ScanLine size={18} /> Share access
        </Button>
        {status === 'connected' && to ? (
          <CreateAgentKey
            device={to}
            disabled={!!deviceBusy}
            callMethod={callMethod}
            onCreated={() => setAccessVersion((v) => v + 1)}
          />
        ) : null}
      </div>
      {status === 'connected' && deviceBusy ? (
        <p role="status" className="settings-hint text-[13px]">
          Agent keys can be created when the device is parked and idle.
        </p>
      ) : null}

      {status === 'connected' ? (
        <AuthorizedApps
          key={`${to}:${accessVersion}`}
          appPublicKey={client.publicKey}
          callMethod={callMethod}
          nameForPeer={peerDisplayName}
          onUnpairSelf={() => forgetDevice(to)}
          onSelfRoleChange={() => void session.refreshCapabilities()}
        />
      ) : (
        <section aria-label="Authorized apps" className="settings-field">
          <h2 className="settings-label">Authorized apps &amp; agents</h2>
          <p className="app-notice">Connect to the device to view and remove authorized apps.</p>
        </section>
      )}

      <div className="settings-footer">
        {forgetDeviceError ? (
          <p role="alert" className="app-notice is-error mb-3">
            {forgetDeviceError}
          </p>
        ) : null}
        {forgetDeviceConfirming ? (
          <div className="grid gap-3">
            <p className="settings-hint text-center text-[13px]">Forget this device from this app? Its authorized apps will stay unchanged.</p>
            <div className="grid grid-cols-2 gap-3">
              <Button variant="secondary" onClick={() => setForgetDeviceConfirming(false)} disabled={forgetDeviceBusy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void confirmForgetDevice()} disabled={forgetDeviceBusy}>
                {forgetDeviceBusy ? 'Forgetting…' : 'Forget device'}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="danger" className="w-full" onClick={() => setForgetDeviceConfirming(true)}>
            Forget device
          </Button>
        )}
      </div>
    </div>
  )
}

export function AccessSharingPage({ session, devices }: { session: Pick<AppSession, 'setMode' | 'client' | 'to' | 'status' | 'deviceBusy' | 'location' | 'selectPeer' | 'navigate'>; devices: AppPeer[] }) {
  const pairingRequest = (session.location.state as { pairingRequest?: ScreenPairingRequest } | null)?.pairingRequest
  return (
    <section className="setup-page">
      {pairingRequest && devices.length > 1 ? (
        <SettingsField label="Device to share">
          <Select
            ariaLabel="Device to share"
            value={session.to}
            onChange={(value) => {
              session.selectPeer(value)
              session.navigate(`/${value}/access-share`, { replace: true, state: { pairingRequest } })
            }}
            options={devices.map((peer) => ({ value: peer.publicKey, label: peerDisplayName(peer) }))}
          />
        </SettingsField>
      ) : null}
      <ApproveScreen
        client={session.client}
        device={session.to}
        deviceName={peerDisplayName(session.client.peers[session.to])}
        initialRequest={pairingRequest}
        connected={session.status === 'connected'}
        deviceBusy={!!session.deviceBusy}
        onDone={() => session.setMode('access')}
      />
    </section>
  )
}
