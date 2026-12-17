import { LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AppClient, AppPeer } from './app-client.ts'
import { CopyLinkButton, PairingQRCode, QRScanner } from './pairing-qr.tsx'
import { approveScreenPairing, parseScreenPairingUrl, ScreenPairingSession, type ScreenPairingRequest, type ScreenPairingState, screenPairingUrl } from './screen-pairing.ts'
import { SetupSteps, StepError, StepStatus } from './setup-steps.tsx'
import { RolePicker } from './access-roles.tsx'
import type { AppRole } from './device-methods.ts'
import { Button } from './ui.tsx'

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
  const { phase } = state
  const failed = phase === 'expired' || phase === 'error'
  return (
    <div className="setup-page">
      <SetupSteps
        label="QR pairing steps"
        steps={[
          { title: 'Open Scan QR in the paired app', detail: 'Use a phone that already has access. Open Settings > Access > Scan QR.', state: phase === 'connecting' ? 'done' : phase === 'waiting' ? 'active' : 'todo' },
          {
            title: 'Scan this code',
            detail: 'Hold the paired phone over the code.',
            state: failed ? 'error' : phase === 'connecting' ? 'done' : phase === 'waiting' ? 'active' : 'todo',
            action: request && phase === 'waiting' ? <CopyLinkButton url={screenPairingUrl(request)} /> : undefined,
            children:
              phase === 'opening' ? (
                <StepStatus busy>Connecting to the internet</StepStatus>
              ) : failed ? (
                <StepError message={state.error ?? (phase === 'expired' ? 'This QR code has expired.' : 'Could not connect.')} />
              ) : request && phase === 'waiting' ? (
                <div className="setup-step-media">
                  <PairingQRCode url={screenPairingUrl(request)} />
                </div>
              ) : null,
          },
          {
            title: 'Allow access',
            detail: 'The paired app chooses the access for this app.',
            state: phase === 'connecting' ? 'active' : 'todo',
            children: phase === 'connecting' ? <StepStatus busy>Waiting for the device</StepStatus> : null,
          },
        ]}
      />
      {failed ? (
        <div className="setup-page-actions">
          <Button variant="primary" className="w-full" onClick={() => setGeneration((value) => value + 1)}>
            Show a new QR code
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export const ApproveScreen = ({ client, device, deviceName, connected, initialRequest, onDone }: { client: AppClient; device: string; deviceName: string; connected: boolean; initialRequest?: ScreenPairingRequest; onDone: () => void }) => {
  const [request, setRequest] = useState(initialRequest)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [role, setRole] = useState<AppRole>('read')
  const operation = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => operation.current?.abort(), [])
  const approve = async () => {
    if (!request || busy) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError('')
    try {
      await approveScreenPairing(client, device, request, role, controller.signal)
      if (!controller.signal.aborted) setDone(true)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const scanned = !!request
  return (
    <div className="setup-page">
      <SetupSteps
        label="Access sharing steps"
        steps={[
          { title: 'Show a code in the other app', detail: 'In the other app, open With QR code > Show QR.', state: scanned ? 'done' : 'active' },
          {
            title: 'Scan the code',
            detail: 'Point this phone at the code.',
            state: scanned ? 'done' : error ? 'error' : 'active',
            children: !scanned ? (
              <>
                <div className="setup-step-media">
                  <QRScanner
                    caption="Scan a QR code from another app"
                    onUrl={(url) => {
                      const next = parseScreenPairingUrl(url)
                      if (!next) return false
                      if (next.publicKey === client.publicKey) {
                        setError('This is the code of this app. In the other app, choose Show QR. Then scan that code.')
                        return false
                      }
                      setRequest(next)
                      setError('')
                      return true
                    }}
                  />
                </div>
                {error ? <StepError message={error} /> : null}
              </>
            ) : null,
          },
          {
            title: done ? 'App connected' : 'Allow access',
            detail: done ? undefined : 'Choose the access for the other app.',
            state: done ? 'done' : !scanned ? 'todo' : scanned && error ? 'error' : 'active',
            children: done ? (
              <StepStatus tone="success">The other app now has access to {deviceName}.</StepStatus>
            ) : (
              <>
                {scanned ? <RolePicker value={role} onChange={setRole} disabled={busy} /> : null}
                {busy ? <StepStatus busy>Waiting for the other app</StepStatus> : !connected ? <StepStatus tone="warning">Connect to {deviceName} to allow access. The device must not be busy.</StepStatus> : null}
                {scanned && error ? <StepError message={error} /> : null}
              </>
            ),
          },
        ]}
      />
      {done ? (
        <div className="setup-page-actions">
          <Button variant="primary" className="w-full" onClick={onDone}>
            Done
          </Button>
        </div>
      ) : scanned ? (
        <div className="setup-page-actions">
          <Button variant="primary" className="w-full" disabled={busy || !connected} onClick={() => void approve()}>
            {busy ? <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> : null}
            {busy ? 'Waiting…' : 'Allow access'}
          </Button>
          <Button
            variant="secondary"
            className="w-full"
            disabled={busy}
            onClick={() => {
              setRequest(undefined)
              setError('')
            }}
          >
            Scan another QR code
          </Button>
        </div>
      ) : null}
    </div>
  )
}
