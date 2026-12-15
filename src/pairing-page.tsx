import { Bluetooth, LoaderCircle, QrCode, ScanLine } from 'lucide-react'
import { Navigate } from 'react-router'
import { SettingsField } from './settings-fields.tsx'
import { Button, Select } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'
import { ReceiveAccessQR } from './access-qr.tsx'
import { ApproveScreen, ConnectWithPhone } from './screen-pairing-ui.tsx'
import { parseScreenPairingUrl } from './screen-pairing.ts'
import { type BlePairingState, peerDisplayName } from './app-state.ts'
import type { PairingStage } from './bluetooth-errors.ts'
import { DeviceLights, SetupSteps, type StepState, StepError, StepStatus } from './setup-steps.tsx'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'

export function PairingPage({ session }: { session: Pick<AppSession, 'blePairing' | 'connectBluetooth' | 'client' | 'pairPage' | 'location' | 'selectPeer' | 'navigate' | 'to' | 'status' | 'deviceBusy'> }) {
  const { blePairing, connectBluetooth } = session
  const onPaired = (peer: { publicKey: string }) => {
    session.selectPeer(peer.publicKey)
    session.navigate(`/${peer.publicKey}`, { replace: true })
  }
  if (session.pairPage === 'qr' || session.pairPage === 'phone') {
    const scan = session.pairPage === 'qr'
    return (
      <div className="setup-page">
        <div role="group" aria-label="QR pairing method" className="mx-auto grid w-full max-w-xs grid-cols-2 gap-1 rounded-[14px] bg-[var(--sheet-panel)] p-[3px]">
          {(
            [
              { path: 'phone', label: 'Show QR', icon: QrCode },
              { path: 'qr', label: 'Scan QR', icon: ScanLine },
            ] as const
          ).map(({ path, label, icon: Icon }) => (
            <Button
              key={path}
              aria-pressed={session.pairPage === path}
              className="flex min-h-10 items-center justify-center gap-2 rounded-[11px] text-sm font-semibold text-[var(--sheet-muted)] aria-pressed:bg-[var(--sheet-raised)] aria-pressed:text-[var(--sheet-text)] aria-pressed:shadow-[inset_0_0_0_1px_var(--sheet-border-strong)]"
              onClick={() => {
                if (session.pairPage !== path) session.navigate(`/pair/${path}`, { replace: true })
              }}
            >
              <Icon size={16} />
              <span>{label}</span>
            </Button>
          ))}
        </div>
        {scan ? (
          <ReceiveAccessQR key={session.location.hash} client={session.client} initialUrl={session.location.hash ? `https://app.asius.ai/pair${session.location.hash}` : undefined} onPaired={onPaired} />
        ) : (
          <ConnectWithPhone client={session.client} onPaired={onPaired} />
        )}
      </div>
    )
  }
  if (session.pairPage === 'approve') {
    const request = parseScreenPairingUrl(`https://app.asius.ai${session.location.pathname}${session.location.search}${session.location.hash}`)
    const devices = Object.values(session.client.peers).filter((peer) => peer.publicKey !== DEMO_DEVICE_PUBLIC_KEY)
    if (!request)
      return (
        <div className="setup-page">
          <p role="alert" className="app-notice is-error">
            This QR code is invalid. Ask the other app to show a new code.
          </p>
        </div>
      )
    if (!devices.length)
      return (
        <div className="setup-page">
          <p className="app-notice">Open this link in an app that already has device access.</p>
        </div>
      )
    const selected = devices.find((peer) => peer.publicKey === session.to)
    return (
      <section className="setup-page">
        <SettingsField label="Device to share">
          <Select
            ariaLabel="Device to share"
            value={selected?.publicKey ?? ''}
            onChange={(value) => session.selectPeer(value)}
            options={[...(selected ? [] : [{ value: '', label: 'Select a device', disabled: true }]), ...devices.map((peer) => ({ value: peer.publicKey, label: peerDisplayName(peer) }))]}
          />
        </SettingsField>
        {selected ? (
          <ApproveScreen
            key={`${selected.publicKey}:${request.requestId}`}
            client={session.client}
            device={selected.publicKey}
            deviceName={peerDisplayName(selected)}
            initialRequest={request}
            connected={session.status === 'connected' && !session.deviceBusy}
            onDone={() => session.navigate(`/${selected.publicKey}/access`)}
          />
        ) : null}
      </section>
    )
  }
  if (session.pairPage === 'demo' || (!session.pairPage && session.location.hash.startsWith('#share='))) return null
  if (!session.client.native || session.pairPage !== 'bluetooth') return <Navigate to="/pair" replace />
  return <BluetoothPairing pairing={blePairing} onSelect={() => void connectBluetooth({ pick: true, startPairing: true }).catch(() => {})} />
}

const STAGES: PairingStage[] = ['mode', 'select', 'code', 'confirm']

/** Step states for Bluetooth pairing. The system dialogs cover steps 2 and 3, so a running attempt shows steps 3 and 4 as current. */
export const bluetoothStepStates = (pairing: Pick<BlePairingState, 'status' | 'errorStage'>): StepState[] => {
  if (pairing.status === 'error') {
    const failed = STAGES.indexOf(pairing.errorStage ?? 'select')
    return STAGES.map((_, index) => (index < failed ? 'done' : index === failed ? 'error' : 'todo'))
  }
  if (pairing.status === 'connecting' || pairing.status === 'waiting') return ['done', 'done', 'active', 'active']
  if (pairing.status === 'paired') return ['done', 'done', 'done', 'done']
  return ['active', 'todo', 'todo', 'todo']
}

export function BluetoothPairing({ pairing, onSelect }: { pairing: BlePairingState; onSelect: () => void }) {
  const states = bluetoothStepStates(pairing)
  const busy = pairing.status === 'connecting' || pairing.status === 'waiting'
  const error = (stage: PairingStage) => (pairing.status === 'error' && (pairing.errorStage ?? 'select') === stage ? <StepError message={pairing.error ?? 'Bluetooth pairing failed.'} detail={pairing.errorDetail} /> : null)
  return (
    <div className="setup-page">
      <header className="setup-page-header">
        <span className="setup-page-mark" aria-hidden="true">
          <Bluetooth size={22} />
        </span>
        <h2>Pair over Bluetooth</h2>
        <p>Keep the device powered on and near this phone.</p>
      </header>
      <SetupSteps
        label="Bluetooth pairing steps"
        steps={[
          {
            title: 'Start pairing mode',
            detail: 'Hold the device button for 3 seconds. The lights blink blue for 2 minutes.',
            state: states[0],
            children: (
              <>
                <DeviceLights pattern="blink-blue" label="Lights blink blue" />
                {error('mode')}
              </>
            ),
          },
          { title: 'Select the device', detail: 'Tap Select device. Choose your Asius device in the list.', state: states[1], children: error('select') },
          { title: 'Check the code', detail: 'The phone shows a six-digit code. Tap Pair. The device speaks the code too.', state: states[2], children: error('code') },
          {
            title: 'Confirm on the device',
            detail: 'The lights pulse amber while the device waits. Within 30 seconds, hold the device button for 3 seconds. A short press cancels.',
            state: states[3],
            children: (
              <>
                <DeviceLights pattern="pulse-amber" label="Lights pulse amber twice every 2 seconds" />
                {busy ? <StepStatus busy>Waiting for the device</StepStatus> : null}
                {error('confirm')}
              </>
            ),
          },
        ]}
      />
      <div className="setup-page-actions">
        <Button variant="primary" className="w-full" onClick={onSelect} disabled={busy}>
          {busy ? <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> : <Bluetooth size={18} aria-hidden="true" />}
          {busy ? 'Pairing…' : 'Select device'}
        </Button>
      </div>
    </div>
  )
}
