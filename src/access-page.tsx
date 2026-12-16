import { SettingsField } from './settings-fields.tsx'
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
    'accessVersion' | 'callMethod' | 'client' | 'refreshCapabilities' | 'confirmForgetDevice' | 'forgetDevice' | 'forgetDeviceBusy' | 'forgetDeviceConfirming' | 'forgetDeviceError' | 'setForgetDeviceConfirming' | 'status' | 'to' | 'setMode'
  >
}) {
  const { accessVersion, callMethod, client, confirmForgetDevice, forgetDevice, forgetDeviceBusy, forgetDeviceConfirming, forgetDeviceError, setForgetDeviceConfirming, status, to } = session
  return (
    <div className="settings-page">
      <SettingsField label="Share access">
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={() => session.setMode('access-scan')}>
            <ScanLine size={18} /> Scan QR
          </Button>
          <Button variant="secondary" onClick={() => session.setMode('access-qr')}>
            <QrCode size={18} /> Show QR
          </Button>
        </div>
      </SettingsField>

      {status === 'connected' ? (
        <AuthorizedApps key={`${to}:${accessVersion}`} appPublicKey={client.publicKey} callMethod={callMethod} nameForPeer={peerDisplayName} onUnpairSelf={() => forgetDevice(to)} onSelfRoleChange={() => void session.refreshCapabilities()} />
      ) : (
        <section aria-label="Authorized apps" className="settings-field">
          <h2 className="settings-label">Authorized apps</h2>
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

export function AccessSharingPage({ session }: { session: Pick<AppSession, 'setMode' | 'client' | 'to' | 'mode' | 'status' | 'deviceBusy'> }) {
  const enabled = session.status === 'connected' && !session.deviceBusy
  if (session.mode === 'access-qr') return <ShareAccessQR client={session.client} device={session.to} enabled={enabled} />
  return <ApproveScreen client={session.client} device={session.to} deviceName={peerDisplayName(session.client.peers[session.to])} connected={enabled} onDone={() => session.setMode('access')} />
}
