import { useEffect, useRef, useState } from 'react'
import type { AppClient, AppPeer } from './app-client.ts'
import { shortKey } from './app-state.ts'
import { AccessShareSession, accessShareUrl, parseAccessShareUrl, ScreenPairingSession } from './screen-pairing.ts'
import { PairingQRCode, QRScanner } from './pairing-qr.tsx'
import { Button } from './ui.tsx'

export function ShareAccessQR({ client, device, enabled }: { client: AppClient; device: string; enabled: boolean }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [generation, setGeneration] = useState(0)
  const [expired, setExpired] = useState(false)
  const [used, setUsed] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: explicitly replace an expired or consumed invitation
  useEffect(() => {
    let current = true
    setUrl('')
    setError('')
    setExpired(false)
    setUsed(false)
    let session: AccessShareSession | undefined
    if (enabled) {
      session = new AccessShareSession(client, device, (used) => {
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
  }, [client, device, enabled, generation])
  return (
    <section className="grid gap-4 text-center">
      <p className="text-sm text-[var(--sheet-muted)]">In the other app, choose Scan QR to receive full access to this device.</p>
      {!enabled ? (
        <p role="status">Connect to the device to share access. The device must not be busy.</p>
      ) : url ? (
        <>
          <PairingQRCode url={url} />
          <p className="text-xs text-[var(--sheet-muted)]">Valid for five minutes. Can be used once.</p>
        </>
      ) : (
        <p role="status">{used ? 'App connected.' : expired ? 'This QR code has expired.' : error ? '' : 'Creating access code…'}</p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {enabled && (url || expired || used || error) ? <Button onClick={() => setGeneration((value) => value + 1)}>Show a new QR code</Button> : null}
    </section>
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
  return (
    <section className="grid gap-4">
      <p className="text-sm text-[var(--sheet-muted)]">In the paired app, open Access &gt; Show QR. Scan its code here.</p>
      {!url ? (
        <QRScanner
          onUrl={(value) => {
            if (!parseAccessShareUrl(value)) return false
            setUrl(value)
            return true
          }}
        />
      ) : null}
      {device ? (
        <>
          <p>
            Connect to device <span className="font-mono text-sm">{shortKey(device)}</span>?
          </p>
          <p className="text-sm text-[var(--sheet-muted)]">This gives this app access to cameras, recordings and settings.</p>
          <Button variant="primary" disabled={busy} onClick={() => void connect()}>
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
        </>
      ) : null}
      {url && !device && !error ? <p role="status">Checking access code…</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {url && !busy ? (
        <Button variant="secondary" onClick={() => setUrl('')}>
          Scan another QR code
        </Button>
      ) : null}
    </section>
  )
}
