import { BackButton } from './page-back.tsx'
import { Bluetooth, ChevronRight, Play, QrCode, ScanLine } from 'lucide-react'
import { Button } from './ui.tsx'

type LandingProps = {
  bluetoothAvailable: boolean
  hasDevice: boolean
  onBack?: () => void
  onBluetooth: () => void
  onScanQR: () => void
  onShowQR: () => void
  onDemo: () => void
}

const Action = ({ description, icon, label, onClick, primary = false }: { description: string; icon: React.ReactNode; label: string; onClick: () => void; primary?: boolean }) => (
  <Button
    className={`flex min-h-[4.5rem] w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition active:scale-[0.99] ${
      primary ? 'border-blue-400/20 bg-blue-500 text-white active:bg-blue-400' : 'border-white/[0.08] bg-white/[0.045] active:bg-white/[0.08]'
    }`}
    onClick={onClick}
  >
    <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${primary ? 'bg-white/15 text-white' : 'bg-zinc-800 text-zinc-300'}`}>{icon}</span>
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-semibold">{label}</span>
      <span className={`mt-0.5 block text-xs leading-5 ${primary ? 'text-blue-100' : 'text-zinc-500'}`}>{description}</span>
    </span>
    <ChevronRight size={18} className={`shrink-0 ${primary ? 'text-blue-100' : 'text-zinc-600'}`} />
  </Button>
)

export const Landing = ({ bluetoothAvailable, hasDevice, onBack, onBluetooth, onScanQR, onShowQR, onDemo }: LandingProps) => (
  <main className="landing theme-dark fixed inset-0 overflow-hidden bg-[#09090b] text-zinc-100">
    {onBack ? (
      <div className="landing-back-row">
        <BackButton className="landing-back" onClick={onBack} />
      </div>
    ) : null}
    <div className="landing-content mx-auto flex h-full w-full max-w-[var(--page-max-width)] flex-col justify-center">
      <header className="landing-intro text-center">
        <img src="/asius-logo.svg" alt="Asius" className="landing-logo mx-auto brightness-0 invert" />
        <h1 className="mt-4 text-[1.75rem] font-semibold tracking-tight">{hasDevice || onBack ? 'Pair new device' : 'Welcome to Asius'}</h1>
        <p className="mx-auto mt-2 max-w-xs text-sm leading-5 text-zinc-500">Pair your Asius or comma device to manage settings and view your drives.</p>
      </header>
      <div className="landing-options">
        <div className="grid gap-2.5">
          <Action icon={<ScanLine size={21} />} label="Scan QR" description="Scan an access code from a paired app" onClick={onScanQR} />
          <Action icon={<QrCode size={21} />} label="Show QR" description="Let a paired app give you access" onClick={onShowQR} />
          <Action primary={bluetoothAvailable} icon={<Bluetooth size={21} />} label="Pair over Bluetooth" description="Asius and supported comma devices" onClick={onBluetooth} />
        </div>
        <div className="mt-5 border-t border-white/[0.08] pt-3">
          <Button className="flex min-h-11 w-full items-center justify-center gap-2 text-sm text-zinc-400 active:text-white" onClick={onDemo}>
            <Play size={16} /> Try a demo
          </Button>
        </div>
      </div>
    </div>
  </main>
)
