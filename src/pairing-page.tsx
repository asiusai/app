import { Bluetooth } from 'lucide-react'
import { Button } from './ui.tsx'
import { BluetoothErrorMessage } from './app-layout.tsx'
import type { AppSession } from './use-app-session.ts'
import { ReceiveAccessQR } from './access-qr.tsx'
import { ApproveScreen, ConnectWithPhone } from './screen-pairing-ui.tsx'
import { parseScreenPairingUrl } from './screen-pairing.ts'
import { peerDisplayName } from './app-state.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'

export function PairingPage({ session }: { session: Pick<AppSession, 'blePairing' | 'bluetoothAvailable' | 'connectBluetooth' | 'client' | 'pairPage' | 'location' | 'selectPeer' | 'navigate' | 'to' | 'status' | 'ignitionOff'> }) {
  const { blePairing, bluetoothAvailable, connectBluetooth } = session
  const onPaired = (peer: { publicKey: string }) => {
    session.selectPeer(peer.publicKey)
    session.navigate(`/${peer.publicKey}`, { replace: true })
  }
  if (session.pairPage === 'qr') return <ReceiveAccessQR key={session.location.hash} client={session.client} initialUrl={session.location.hash ? `https://app.asius.ai/pair${session.location.hash}` : undefined} onPaired={onPaired} />
  if (session.pairPage === 'phone') return <ConnectWithPhone client={session.client} onPaired={onPaired} />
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
          <select aria-label="Device to share" className="rounded-xl bg-zinc-800 p-3" value={selected?.publicKey ?? ''} onChange={(event) => session.selectPeer(event.target.value)}>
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
          <p className="mt-2 max-w-xs text-sm leading-6 text-zinc-400">Hold the device button for 3 seconds to start.</p>
          <p className="mt-3 max-w-xs text-sm leading-6 text-zinc-400">Match the spoken code with your phone. Confirm within 30 seconds.</p>
          <p className="mt-4 max-w-xs text-sm leading-6 text-zinc-200">Hold the device button for 3 seconds to confirm. Press briefly to cancel.</p>
          <p className="mt-3 text-xs text-zinc-500">Comma devices: use Bluetooth Pairing in Settings.</p>
        </div>

        {blePairing.status === 'error' ? (
          <div className="mx-3 mt-6 rounded-xl bg-red-500/10 p-3">
            <BluetoothErrorMessage message={blePairing.error ?? 'Bluetooth pairing failed.'} detail={blePairing.errorDetail} />
          </div>
        ) : blePairing.status === 'connecting' ? (
          <div role="status" className="mx-3 mt-6 rounded-xl bg-white/[0.04] p-3 text-center text-sm text-zinc-400">
            Connecting... Check the spoken code and the system Bluetooth prompt. Hold to confirm; press briefly to cancel.
          </div>
        ) : blePairing.status === 'waiting' ? (
          <div className="mx-3 mt-6 rounded-xl bg-white/[0.04] p-3 text-center text-sm text-zinc-400">Authorizing this app…</div>
        ) : null}

        <Button
          className="mb-1 mt-auto flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl bg-blue-500 px-4 text-sm font-semibold text-white shadow-lg shadow-blue-950/30 active:bg-blue-400 disabled:opacity-40"
          onClick={() => void connectBluetooth({ pick: true, startPairing: true }).catch(() => {})}
          disabled={!bluetoothAvailable || blePairing.status === 'connecting' || blePairing.status === 'waiting'}
        >
          <Bluetooth size={18} /> {blePairing.status === 'connecting' || blePairing.status === 'waiting' ? 'Pairing…' : 'Select device'}
        </Button>
      </section>

      {!bluetoothAvailable ? <p className="text-center text-sm text-zinc-400">Use the Android or iOS app, or a browser with Bluetooth support, to pair.</p> : null}
    </div>
  )
}
