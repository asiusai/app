import { ArrowRight, Bluetooth, Play, QrCode } from 'lucide-react'
import { BackButton } from './page-back.tsx'
import { Button } from './ui.tsx'
import { LedCometProduct } from './led-comet.tsx'

type LandingProps = {
  pairing: boolean
  onBack?: () => void
  onBluetooth?: () => void
  onQR: () => void
  onDemo: () => void
}

export const Landing = ({ pairing, onBack, onBluetooth, onQR, onDemo }: LandingProps) => (
  <main className="landing theme-dark">
    {onBack ? (
      <div className="landing-back">
        <BackButton label="Back to device" onClick={onBack} />
      </div>
    ) : null}
    <div className="landing-content">
      <figure className="landing-studio">
        <LedCometProduct className="landing-product" />
        <figcaption>
          <img src="/asius-logo.svg" width="23" height="23" alt="" />
          Asius v0
        </figcaption>
      </figure>
      <section className="landing-panel">
        <h1>{pairing ? 'Pair new device' : 'Welcome to Asius'}</h1>
        <p>{pairing && !onBluetooth ? 'Scan or show a QR code with an app that already has device access.' : 'Pair your Asius device to manage its settings and software.'}</p>
        <div className="landing-actions">
          {onBluetooth && (
            <Button className="landing-action is-primary" onClick={onBluetooth}>
              <Bluetooth size={19} /> Pair over Bluetooth <ArrowRight size={17} />
            </Button>
          )}
          <Button className={onBluetooth ? 'landing-action' : 'landing-action is-primary'} onClick={onQR}>
            <QrCode size={19} /> With QR code <ArrowRight size={17} />
          </Button>
          <Button className="landing-demo" onClick={onDemo}>
            <Play size={14} /> Try a demo
          </Button>
        </div>
      </section>
    </div>
  </main>
)
