import { useEffect, useRef, useState } from 'react'
import type { AppClient, AppPeer } from './app-client.ts'
import { shortKey } from './app-state.ts'
import { RolePicker } from './access-roles.tsx'
import type { AppRole } from './device-methods.ts'
import { AccessShareSession, accessShareUrl, parseAccessShareUrl, ScreenPairingSession } from './screen-pairing.ts'
import { PairingQRCode, QRScanner } from './pairing-qr.tsx'
import { SetupSteps, StepError, StepStatus } from './setup-steps.tsx'
import { Button } from './ui.tsx'

export function ShareAccessQR({ client, device, enabled }: { client: AppClient; device: string; enabled: boolean }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [generation, setGeneration] = useState(0)
  const [expired, setExpired] = useState(false)
  const [used, setUsed] = useState(false)
  const [role, setRole] = useState<AppRole>('write')
  // biome-ignore lint/correctness/useExhaustiveDependencies: explicitly replace an expired or consumed invitation
  useEffect(() => {
    let current = true
    setUrl('')
    setError('')
    setExpired(false)
    setUsed(false)
    let session: AccessShareSession | undefined
    if (enabled) {
      session = new AccessShareSession(client, device, role, (used) => {
        if (current) {
          setUrl('')
          setUsed(used)
          setExpired(!used)
        }
      })
      void session.ready
        .then(() => {
          if (current) setUrl(accessShareUrl(session!.request))
        })
        .catch((failure) => {
          if (current) setError(failure instanceof Error ? failure.message : String(failure))
        })
    }
    return () => {
      current = false
      session?.close()
    }
  }, [client, device, enabled, generation, role])
  const failed = !!error || expired
  return (
    <div className="setup-page">
      <SetupSteps
        label="Access sharing steps"
        steps={[
          {
            title: 'Choose access',
            state: used ? 'done' : 'active',
            children: used ? null : <RolePicker value={role} onChange={setRole} />,
          },
          { title: 'Open Scan QR in the other app', detail: 'In the other app, open With QR code > Scan QR.', state: used ? 'done' : 'active' },
          {
            title: 'Scan this code',
            detail: 'The code works once, for 5 minutes.',
            state: used ? 'done' : failed ? 'error' : enabled ? 'active' : 'todo',
            children: !enabled ? (
              <StepStatus tone="warning">Connect to the device to share access. The device must not be busy.</StepStatus>
            ) : url ? (
              <div className="setup-step-media">
                <PairingQRCode url={url} />
              </div>
            ) : error ? (
              <StepError message={error} />
            ) : expired ? (
              <StepError message="This QR code has expired." />
            ) : used ? null : (
              <StepStatus busy>Creating access code</StepStatus>
            ),
          },
          {
            title: 'App connected',
            detail: 'The other app opens this device.',
            state: used ? 'done' : 'todo',
            children: used ? <StepStatus tone="success">The other app now has access.</StepStatus> : null,
          },
        ]}
      />
      {enabled && (url || expired || used || error) ? (
        <div className="setup-page-actions">
          <Button variant={url ? 'secondary' : 'primary'} className="w-full" onClick={() => setGeneration((value) => value + 1)}>
            Show a new QR code
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function ReceiveAccessQR({ client, initialUrl, onPaired }: { client: AppClient; initialUrl?: string; onPaired: (peer: AppPeer) => void }) {
  const [url, setUrl] = useState(initialUrl ?? '')
  const [device, setDevice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<ScreenPairingSession | undefined>(undefined)
  useEffect(() => () => pending.current?.close(), [])
  useEffect(() => {
    pending.current?.close()
    setBusy(false)
    setDevice('')
    setError('')
    if (!url) return
    const request = parseAccessShareUrl(url)
    if (!request || request.publicKey === client.publicKey) setError('This access code is invalid. Ask for a new QR code.')
    else setDevice(request.device)
  }, [client, url])
  const connect = () => {
    if (busy || !device) return
    const request = parseAccessShareUrl(url)
    if (!request) return
    setBusy(true)
    setError('')
    pending.current = new ScreenPairingSession(
      client,
      (state) => {
        if (state.phase === 'error' || state.phase === 'expired') {
          pending.current?.close()
          setBusy(false)
          setError(state.error ?? 'This QR code has expired. Ask for a new code.')
        }
      },
      (peer) => {
        setBusy(false)
        onPaired(peer)
      },
      request,
    )
  }
  // An invalid code fails the scan step. A failed connection fails the connect step.
  const errorStep = device ? 2 : 1
  return (
    <div className="setup-page">
      <SetupSteps
        label="QR pairing steps"
        steps={[
          { title: 'Show a code in the paired app', detail: 'Use a phone that already has access. Open Settings > Access > Show QR.', state: url ? 'done' : 'active' },
          {
            title: 'Scan the code',
            detail: 'Point this phone at the code.',
            state: error && errorStep === 1 ? 'error' : device ? 'done' : 'active',
            children: (
              <>
                {!url ? (
                  <div className="setup-step-media">
                    <QRScanner
                      onUrl={(value) => {
                        if (!parseAccessShareUrl(value)) return false
                        setUrl(value)
                        return true
                      }}
                    />
                  </div>
                ) : null}
                {url && !device && !error ? <StepStatus busy>Checking access code</StepStatus> : null}
                {error && errorStep === 1 ? <StepError message={error} /> : null}
              </>
            ),
          },
          {
            title: 'Connect',
            detail: 'Tap Connect. The app that showed the code chose the access for this app: Full access, View and navigate, or Recordings only.',
            state: error && errorStep === 2 ? 'error' : device ? 'active' : 'todo',
            children: device ? (
              <>
                <p className="setup-step-detail">
                  Device <span className="font-mono">{shortKey(device)}</span>
                </p>
                {busy ? <StepStatus busy>Connecting</StepStatus> : null}
                {error && errorStep === 2 ? <StepError message={error} /> : null}
              </>
            ) : null,
          },
        ]}
      />
      {device || (url && !busy) ? (
        <div className="setup-page-actions">
          {device ? (
            <Button variant="primary" className="w-full" disabled={busy} onClick={() => void connect()}>
              {busy ? 'Connecting…' : 'Connect'}
            </Button>
          ) : null}
          {url && !busy ? (
            <Button variant="secondary" className="w-full" onClick={() => setUrl('')}>
              Scan another QR code
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
