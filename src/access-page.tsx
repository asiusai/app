import { AuthorizedApps } from './authorized-apps.tsx'
import { Button } from './ui.tsx'
import { peerDisplayName } from './app-state.ts'
import type { AppSession } from './use-app-session.ts'
import { QrCode, ScanLine } from 'lucide-react'
import { ShareAccessQR } from './access-qr.tsx'
import { ApproveScreen } from './screen-pairing-ui.tsx'

export function AccessSettings({
  session,
}: {
  session: Pick<
    AppSession,
    'accessVersion' | 'callMethod' | 'client' | 'confirmForgetDevice' | 'forgetDevice' | 'forgetDeviceBusy' | 'forgetDeviceConfirming' | 'forgetDeviceError' | 'setForgetDeviceConfirming' | 'status' | 'to' | 'setMode'
  >
}) {
  const { accessVersion, callMethod, client, confirmForgetDevice, forgetDevice, forgetDeviceBusy, forgetDeviceConfirming, forgetDeviceError, setForgetDeviceConfirming, status, to } = session
  return (
    <div className="grid gap-7">
      <section className="grid gap-3">
        <h2 className="font-medium">Share access</h2>
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" className="flex items-center justify-center gap-2" onClick={() => session.setMode('access-scan')}>
            <ScanLine size={18} /> Scan QR
          </Button>
          <Button variant="secondary" className="flex items-center justify-center gap-2" onClick={() => session.setMode('access-qr')}>
            <QrCode size={18} /> Show QR
          </Button>
        </div>
      </section>

      {status === 'connected' ? (
        <AuthorizedApps key={`${to}:${accessVersion}`} appPublicKey={client.publicKey} callMethod={callMethod} nameForPeer={peerDisplayName} onUnpairSelf={() => forgetDevice(to)} />
      ) : (
        <section aria-label="Authorized apps">
          <h2 className="px-1 font-medium">Authorized apps</h2>
          <p className="mt-1 px-1 text-xs text-zinc-500">Connect to the device to view and remove authorized apps.</p>
        </section>
      )}

      <div className="border-t border-white/[0.07] pt-6">
        {forgetDeviceError ? (
          <p role="alert" className="mb-3 rounded-xl bg-red-500/10 p-3 text-sm text-red-400">
            {forgetDeviceError}
          </p>
        ) : null}
        {forgetDeviceConfirming ? (
          <div className="grid gap-3">
            <p className="text-center text-sm text-zinc-500">Forget this device from this app? Its authorized apps will stay unchanged.</p>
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

export function AccessSharingPage({ session }: { session: Pick<AppSession, 'setMode' | 'client' | 'to' | 'mode' | 'status' | 'ignitionOff'> }) {
  const enabled = session.status === 'connected' && session.ignitionOff
  if (session.mode === 'access-qr') return <ShareAccessQR client={session.client} device={session.to} enabled={enabled} />
  return <ApproveScreen client={session.client} device={session.to} deviceName={peerDisplayName(session.client.peers[session.to])} connected={enabled} onDone={() => session.setMode('access')} />
}
