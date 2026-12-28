import { Check, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ExpirySelect, expiryTimestamp, PermissionsPicker, type ExpiryPreset } from './access-roles.tsx'
import { generateAgentKey } from './agent-token.ts'
import type { AppPeer } from './app-client.ts'
import { peerDisplayName } from './app-state.ts'
import { READ_PERMISSIONS, type PeerPermissions } from './device-methods.ts'
import { CopyLinkButton, PairingQRCode } from './pairing-qr.tsx'
import { serverUrls } from './server-urls.ts'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { StepError, StepStatus } from './setup-steps.tsx'
import { Button, Select } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'

type OAuthRequestInfo = {
  clientName: string
  clientId: string
  redirectHost: string
  scope: string
  expiresAt: number
  completed: boolean
}

function resolveApiOrigin(search: string): string {
  const param = new URLSearchParams(search).get('api')
  if (param) {
    try {
      const url = new URL(param)
      if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
        return url.origin
      }
    } catch {
      // Ignore invalid origin override.
    }
  }
  return serverUrls.api || 'https://api.asius.ai'
}

export function AuthorizePage({
  session,
  devices: allDevices,
}: {
  session: Pick<AppSession, 'client' | 'to' | 'status' | 'deviceBusy' | 'location' | 'selectPeer' | 'navigate' | 'callMethod'>
  devices: AppPeer[]
}) {
  const params = new URLSearchParams(session.location.search)
  const requestId = params.get('request') ?? ''
  const apiOrigin = resolveApiOrigin(session.location.search)
  const devices = allDevices.filter((peer) => peer.permissions?.write !== false)
  const selectedDevice = devices.find((peer) => peer.publicKey === session.to) ?? devices[0]

  const [info, setInfo] = useState<OAuthRequestInfo>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [label, setLabel] = useState('')
  const [permissions, setPermissions] = useState<PeerPermissions>(READ_PERMISSIONS)
  const [expiry, setExpiry] = useState<ExpiryPreset>('never')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [approved, setApproved] = useState(false)
  const redirected = useRef(false)

  // Make sure the selected device connects while this consent page is open.
  useEffect(() => {
    if (selectedDevice && selectedDevice.publicKey !== session.to) {
      session.selectPeer(selectedDevice.publicKey)
    }
  }, [selectedDevice, session])

  // Load OAuth request metadata from api.asius.ai.
  useEffect(() => {
    if (!/^[a-f0-9]{48}$/.test(requestId)) {
      setLoading(false)
      setLoadError('Invalid authorization link. Start connecting again from your AI app.')
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError('')
    void fetch(`${apiOrigin}/oauth/request?request=${encodeURIComponent(requestId)}`)
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error_description?: string }
          throw new Error(body.error_description || 'This authorization request has expired. Try connecting again from your AI app.')
        }
        return (await response.json()) as OAuthRequestInfo
      })
      .then((loaded) => {
        if (cancelled) return
        setInfo(loaded)
        setLabel((current) => current || loaded.clientName)
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [apiOrigin, requestId])

  // When this browser has no paired device, show a QR code and poll until a paired phone approves.
  useEffect(() => {
    if (devices.length > 0 || !info || info.completed || loadError) return
    const timer = window.setInterval(() => {
      if (redirected.current) return
      void fetch(`${apiOrigin}/oauth/status?request=${encodeURIComponent(requestId)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((status: { status?: string; redirectUrl?: string } | null) => {
          if (!status) return
          if (status.status === 'completed' && status.redirectUrl && !redirected.current) {
            redirected.current = true
            window.location.assign(status.redirectUrl)
          } else if (status.status === 'expired') {
            setLoadError('This authorization request expired. Try connecting again from your AI app.')
          }
        })
        .catch(() => {})
    }, 2000)
    return () => window.clearInterval(timer)
  }, [apiOrigin, devices.length, info, loadError, requestId])

  const authorize = async () => {
    if (!selectedDevice || !info || busy) return
    const peerLabel = label.trim() || info.clientName || 'AI agent'
    setBusy(true)
    setError('')
    try {
      const generated = await generateAgentKey(selectedDevice.publicKey, {
        apiHost: apiOrigin,
        storageHost: serverUrls.storage || undefined,
      })
      const expiresAt = expiryTimestamp(expiry)
      await session.client.callMethod(
        selectedDevice.publicKey,
        'setAuthorizedPeer',
        {
          publicKey: generated.publicKey,
          storagePublicKey: generated.storagePublicKey,
          label: peerLabel.slice(0, 80),
          permissions,
          ...(expiresAt !== null ? { expiresAt } : {}),
        },
        30_000,
      )
      const response = await fetch(`${apiOrigin}/oauth/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          request: requestId,
          seed: generated.seed,
          device: selectedDevice.publicKey,
          ...(apiOrigin !== 'https://api.asius.ai' ? { apiHost: apiOrigin } : {}),
          ...(serverUrls.storage && serverUrls.storage !== 'https://storage.asius.ai' ? { storageHost: serverUrls.storage } : {}),
        }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error_description?: string }
        throw new Error(body.error_description || 'Could not finish authorization with the API.')
      }
      const { redirectUrl } = (await response.json()) as { redirectUrl: string }
      setApproved(true)
      redirected.current = true
      window.location.assign(redirectUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="setup-page">
        <StepStatus busy>Loading authorization request…</StepStatus>
      </div>
    )
  }

  if (loadError || !info) {
    return (
      <div className="setup-page">
        <StepError message={loadError || 'Authorization request not found.'} />
      </div>
    )
  }

  const currentUrl = typeof window !== 'undefined' ? window.location.href : ''

  if (!selectedDevice) {
    return (
      <div className="setup-page">
        <header className="setup-page-header">
          <img src="/asius-favicon.svg" alt="Asius" className="h-11 w-11 rounded-2xl" />
          <h2>Authorize {info.clientName}</h2>
          <p>Scan this code with a phone that already has full access to your device. This tab will continue automatically once approved.</p>
        </header>
        {currentUrl ? (
          <div className="setup-step-media">
            <PairingQRCode url={currentUrl} />
            <div className="mt-3 flex justify-center">
              <CopyLinkButton url={currentUrl} />
            </div>
          </div>
        ) : null}
        <StepStatus busy>Waiting for approval from your paired app</StepStatus>
      </div>
    )
  }

  const connected = session.status === 'connected' && session.to === selectedDevice.publicKey
  const canAuthorize = connected && !session.deviceBusy && !busy && !approved

  return (
    <div className="setup-page">
      <header className="setup-page-header">
        <img src="/asius-favicon.svg" alt="Asius" className="h-11 w-11 rounded-2xl" />
        <h2>Authorize {info.clientName}</h2>
        <p>
          Grant {info.clientName} ({info.redirectHost}) its own key on your device. You can change permissions or revoke access anytime in Settings &gt; Access.
        </p>
      </header>

      <div className="grid gap-4">
        {devices.length > 1 ? (
          <SettingsField label="Device">
            <Select
              ariaLabel="Device"
              value={selectedDevice.publicKey}
              disabled={busy}
              onChange={(value) => session.selectPeer(value)}
              options={devices.map((peer) => ({ value: peer.publicKey, label: peerDisplayName(peer) }))}
            />
          </SettingsField>
        ) : (
          <SettingsField label="Device">
            <p className="text-sm font-medium">{peerDisplayName(selectedDevice)}</p>
          </SettingsField>
        )}

        <SettingsField label="Name in Access list">
          <SettingsInput
            aria-label="Name in Access list"
            value={label}
            maxLength={80}
            disabled={busy}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={info.clientName}
          />
        </SettingsField>

        <SettingsField label="Choose what to allow">
          <PermissionsPicker value={permissions} onChange={setPermissions} disabled={busy} />
        </SettingsField>

        <SettingsField label="Expires">
          <ExpirySelect value={expiry} onChange={setExpiry} disabled={busy} />
        </SettingsField>

        {!connected ? (
          <StepStatus busy>Connecting to {peerDisplayName(selectedDevice)}… Keep the device online to add this key.</StepStatus>
        ) : session.deviceBusy ? (
          <StepStatus tone="warning">{peerDisplayName(selectedDevice)} is engaged. Wait until disengaged to authorize a new key.</StepStatus>
        ) : null}

        {error ? <StepError message={error} /> : null}
        {approved ? (
          <StepStatus tone="success">
            <Check size={16} className="inline" /> Authorized. Returning to {info.clientName}…
          </StepStatus>
        ) : null}
      </div>

      <div className="setup-page-actions grid grid-cols-2 gap-3">
        <Button variant="secondary" disabled={busy} onClick={() => session.navigate(session.to ? `/${session.to}` : '/', { replace: true })}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!canAuthorize} onClick={() => void authorize()}>
          {busy ? <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> : null}
          {busy ? 'Authorizing…' : 'Authorize'}
        </Button>
      </div>
    </div>
  )
}
