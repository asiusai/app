import { Bluetooth, QrCode, ScanLine } from 'lucide-react'
import { Navigate } from 'react-router'
import { Button } from './ui.tsx'
import { BluetoothErrorMessage } from './app-layout.tsx'
import type { AppSession } from './use-app-session.ts'
import { ReceiveAccessQR } from './access-qr.tsx'
import { ApproveScreen, ConnectWithPhone } from './screen-pairing-ui.tsx'
import { parseScreenPairingUrl } from './screen-pairing.ts'
import { peerDisplayName } from './app-state.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'

export function PairingPage({ session }: { session: Pick<AppSession, 'blePairing' | 'connectBluetooth' | 'client' | 'pairPage' | 'location' | 'selectPeer' | 'navigate' | 'to' | 'status' | 'ignitionOff'> }) {
  const { blePairing, connectBluetooth } = session
  const onPaired = (peer: { publicKey: string }) => {
    session.selectPeer(peer.publicKey)
    session.navigate(`/${peer.publicKey}`, { replace: true })
  }
  if (session.pairPage === 'qr' || session.pairPage === 'phone') {
    const scan = session.pairPage === 'qr'
    return (
      <div className="mx-auto grid w-full max-w-2xl gap-5">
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
    if (!request) return <p role="alert">This QR code is invalid. Ask the other app to show a new code.</p>
    if (!devices.length) return <p>Open this link in an app that already has device access.</p>
    const selected = devices.find((peer) => peer.publicKey === session.to)
    return (
      <section className="grid gap-5">
        <label className="grid gap-2 text-sm">
          Device to share
          <select aria-label="Device to share" className="app-select rounded-[14px] p-3" value={selected?.publicKey ?? ''} onChange={(event) => session.selectPeer(event.target.value)}>
            {!selected ? (
              <option value="" disabled>
                Select a device
              </option>
            ) : null}
            {devices.map((peer) => (
              <option key={peer.publicKey} value={peer.publicKey}>
                {peerDisplayName(peer)}
              </option>
            ))}
          </select>
        </label>
        {selected ? (
          <ApproveScreen
            key={`${selected.publicKey}:${request.requestId}`}
            client={session.client}
            device={selected.publicKey}
            deviceName={peerDisplayName(selected)}
            initialRequest={request}
            connected={session.status === 'connected' && session.ignitionOff}
            onDone={() => session.navigate(`/${selected.publicKey}/access`)}
          />
        ) : null}
      </section>
    )
  }
  if (session.pairPage === 'demo' || (!session.pairPage && session.location.hash.startsWith('#share='))) return null
  if (!session.client.native || session.pairPage !== 'bluetooth') return <Navigate to="/pair" replace />
  return (
    <div className="mx-auto flex min-h-full w-full max-w-lg flex-col gap-5">
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col items-center px-4 pt-8 text-center">
          <div className="relative grid size-28 place-items-center">
            <span className="absolute inset-0 rounded-full border border-blue-400/10 bg-blue-500/[0.03]" />
            <span className="absolute inset-4 rounded-full border border-blue-400/20 bg-blue-500/[0.05]" />
            <span className="grid size-16 place-items-center rounded-full bg-blue-500 text-white shadow-2xl shadow-blue-500/25">
              <Bluetooth size={30} />
            </span>
          </div>
          <h2 className="mt-5 text-xl font-semibold">Pair over Bluetooth</h2>
          <p className="mt-2 max-w-xs text-sm leading-6 text-[var(--sheet-muted)]">Hold the device button for 3 seconds to start.</p>
          <p className="mt-3 max-w-xs text-sm leading-6 text-[var(--sheet-muted)]">Match the spoken code with your phone. Confirm within 30 seconds.</p>
          <p className="mt-4 max-w-xs text-sm leading-6 text-[var(--sheet-text)]">Hold the device button for 3 seconds to confirm. Press briefly to cancel.</p>
          <p className="mt-3 text-xs text-[var(--sheet-muted)]">Comma devices: use Bluetooth Pairing in Settings.</p>
        </div>

        {blePairing.status === 'error' ? (
          <div className="mx-3 mt-6 rounded-xl bg-red-500/10 p-3">
            <BluetoothErrorMessage message={blePairing.error ?? 'Bluetooth pairing failed.'} detail={blePairing.errorDetail} />
          </div>
        ) : blePairing.status === 'connecting' ? (
          <div role="status" className="app-card mx-3 mt-6 text-center text-sm text-[var(--sheet-muted)]">
            Connecting... Check the spoken code and the system Bluetooth prompt. Hold to confirm; press briefly to cancel.
          </div>
        ) : blePairing.status === 'waiting' ? (
          <div className="app-card mx-3 mt-6 text-center text-sm text-[var(--sheet-muted)]">Authorizing this app…</div>
        ) : null}

        <Button variant="primary" className="mb-1 mt-auto w-full" onClick={() => void connectBluetooth({ pick: true, startPairing: true }).catch(() => {})} disabled={blePairing.status === 'connecting' || blePairing.status === 'waiting'}>
          <Bluetooth size={18} /> {blePairing.status === 'connecting' || blePairing.status === 'waiting' ? 'Pairing…' : 'Select device'}
        </Button>
      </section>
    </div>
  )
}
