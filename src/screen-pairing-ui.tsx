import { Check, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AppClient, AppPeer } from './app-client.ts'
import { PairingQRCode, QRScanner } from './pairing-qr.tsx'
import { approveScreenPairing, parseScreenPairingUrl, ScreenPairingSession, type ScreenPairingRequest, type ScreenPairingState, screenPairingUrl } from './screen-pairing.ts'
import { Button } from './ui.tsx'

const primary = 'w-full'

export const ConnectWithPhone = ({ client, onPaired }: { client: AppClient; onPaired: (peer: AppPeer) => void }) => {
  const [generation, setGeneration] = useState(0)
  const [request, setRequest] = useState<ScreenPairingRequest>()
  const [state, setState] = useState<ScreenPairingState>({ phase: 'opening' })
  const onPairedRef = useRef(onPaired)
  onPairedRef.current = onPaired
  // biome-ignore lint/correctness/useExhaustiveDependencies: explicitly regenerate the expiring QR session
  useEffect(() => {
    setState({ phase: 'opening' })
    const session = new ScreenPairingSession(client, setState, (peer) => onPairedRef.current(peer))
    setRequest(session.request)
    return () => session.close()
  }, [client, generation])
  return (
    <section className="grid gap-5 px-2 py-4 text-center sm:grid-cols-2 sm:items-center sm:text-left">
      <div className="sm:col-start-1 sm:row-start-1">
        <h2 className="text-xl font-semibold">Scan with your paired app</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[var(--sheet-muted)]">In your paired app, open Access &gt; Scan QR and scan this QR code.</p>
      </div>
      {request && (state.phase === 'waiting' || state.phase === 'connecting') ? (
        <div className="sm:col-start-2 sm:row-span-3 sm:row-start-1">
          <PairingQRCode url={screenPairingUrl(request)} />
        </div>
      ) : null}
      <p role="status" className="flex items-center justify-center gap-2 text-sm text-[var(--sheet-muted)] sm:col-start-1 sm:row-start-2 sm:justify-start">
        {state.phase === 'opening' ? (
          'Connecting to the internet...'
        ) : state.phase === 'error' ? (
          'Could not connect.'
        ) : state.phase === 'expired' ? (
          'This QR code has expired.'
        ) : state.phase === 'connecting' ? (
          <>
            <LoaderCircle size={18} className="animate-spin" />
            Waiting for the device...
          </>
        ) : (
          'Waiting for your paired app'
        )}
      </p>
      {state.error ? (
        <p role="alert" className="text-sm text-red-400 sm:col-start-1">
          {state.error}
        </p>
      ) : null}
      {state.phase === 'expired' || state.phase === 'error' ? (
        <Button variant="primary" className={`${primary} sm:col-start-1`} onClick={() => setGeneration((value) => value + 1)}>
          Show a new QR code
        </Button>
      ) : null}
    </section>
  )
}

export const ApproveScreen = ({ client, device, deviceName, connected, initialRequest, onDone }: { client: AppClient; device: string; deviceName: string; connected: boolean; initialRequest?: ScreenPairingRequest; onDone: () => void }) => {
  const [request, setRequest] = useState(initialRequest)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const operation = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => operation.current?.abort(), [])
  const approve = async () => {
    if (!request || busy) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError('')
    try {
      await approveScreenPairing(client, device, request, controller.signal)
      if (!controller.signal.aborted) setDone(true)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  if (done)
    return (
      <div className="grid justify-items-center gap-4 py-6 text-center">
        <Check size={40} className="text-emerald-400" />
        <h2 className="text-xl font-semibold">App connected</h2>
        <p className="text-sm text-[var(--sheet-muted)]">The other app now has access to {deviceName}.</p>
        <Button variant="primary" className={primary} onClick={onDone}>
          Done
        </Button>
      </div>
    )
  return (
    <div className="grid gap-4">
      <div>
        <h2 className="text-xl font-semibold">{request ? 'Give this app access?' : 'Scan a QR code from another app'}</h2>
        <p className="mt-2 text-sm leading-6 text-[var(--sheet-muted)]">
          {request ? `It will be able to view cameras, recordings and change settings on ${deviceName}. You can remove it under Access.` : 'In the other app, choose Show QR. Then scan its QR code.'}
        </p>
      </div>
      {!request ? (
        <QRScanner
          caption="Scan a QR code from another app"
          onUrl={(url) => {
            const next = parseScreenPairingUrl(url)
            if (!next) return false
            if (next.publicKey === client.publicKey) {
              setError('In the other app, choose Show QR. Then scan that code.')
              return false
            }
            setRequest(next)
            setError('')
            return true
          }}
        />
      ) : null}
      {!connected ? <p className="text-sm text-[var(--sheet-muted)]">Connect to {deviceName} to approve access. The device must not be busy.</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {request ? (
        <>
          <Button variant="primary" className={primary} disabled={busy || !connected} onClick={() => void approve()}>
            {busy ? (
              <>
                <LoaderCircle size={18} className="animate-spin" />
                Waiting for the other app...
              </>
            ) : (
              'Allow access'
            )}
          </Button>
          <Button
            className="min-h-11 text-sm text-[var(--sheet-muted)]"
            disabled={busy}
            onClick={() => {
              setRequest(undefined)
              setError('')
            }}
          >
            Scan another QR code
          </Button>
        </>
      ) : null}
    </div>
  )
}
