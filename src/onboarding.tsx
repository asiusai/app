import { ServiceRegistration } from './service-registration.tsx'
import { useState } from 'react'
import type { OnboardingStatus } from './openpilot-methods.ts'
import type { AppClient } from './app-client.ts'
import { Button } from './ui.tsx'
import './onboarding.css'

export function SetupPages({
  client,
  device,
  status,
  connected,
  onChange,
  registered,
  registrationRequired,
  onRegistered,
}: {
  registered: boolean
  registrationRequired: boolean
  onRegistered: () => void
  client: AppClient
  device: string
  status?: OnboardingStatus
  connected: boolean
  onChange: (status: OnboardingStatus) => void
}) {
  const [termsDone, setTermsDone] = useState(false)
  const [step, setStep] = useState<'attention' | 'mount' | 'sharing'>('attention')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recordFront, setRecordFront] = useState(false)
  const [shareData, setShareData] = useState(false)
  const act = async (method: string, params: unknown) => {
    setBusy(true)
    setError('')
    try {
      onChange((await client.callMethod(device, method, params)) as OnboardingStatus)
    } catch (error) {
      setError(String(error))
    } finally {
      setBusy(false)
    }
  }
  if (!status) return null
  if (!termsDone && (!status.termsAccepted || registrationRequired))
    return (
      <ServiceRegistration
        client={client}
        device={device}
        connected={connected}
        status={status}
        registered={registered}
        onRegistered={onRegistered}
        onComplete={(next) => {
          setTermsDone(true)
          onChange(next)
        }}
      />
    )
  const disabled = busy || !connected
  return (
    <section className="device-setup" aria-label="Device setup">
      <div className="setup-content">
        <p className="setup-eyebrow">Finish setting up your device</p>
        {step === 'attention' ? (
          <>
            <img src="/setup/info.png" alt="" width="64" height="64" />
            <h1>What is openpilot?</h1>
            <ol className="setup-cards">
              <li>openpilot is a driver assistance system.</li>
              <li>You must pay attention at all times.</li>
              <li>You must be ready to take over at any time.</li>
              <li>You are fully responsible for driving the car.</li>
            </ol>
            <Button variant="primary" disabled={disabled} onClick={() => setStep('mount')}>
              Next
            </Button>
          </>
        ) : step === 'mount' ? (
          <>
            <img src="/setup/driver.png" alt="" width="64" height="64" />
            <h1>Driver monitoring</h1>
            <p>openpilot uses the cabin camera to check if the driver is distracted.</p>
            <p>If it does not have a clear view of the driver, unplug and remount before continuing.</p>
            <div className="setup-actions">
              <Button variant="secondary" onClick={() => setStep('attention')}>
                Back
              </Button>
              <Button variant="primary" disabled={disabled} onClick={() => setStep('sharing')}>
                Next
              </Button>
            </div>
          </>
        ) : (
          <>
            <img src="/setup/driver.png" alt="" width="64" height="64" />
            <h1>Cabin camera data</h1>
            <p>Choose whether to record cabin video and share driving data for training. Both are optional.</p>
            <label className="setup-choice">
              <input type="checkbox" checked={recordFront} onChange={(e) => setRecordFront(e.target.checked)} />
              Record cabin camera video
            </label>
            <label className="setup-choice">
              <input type="checkbox" checked={shareData} onChange={(e) => setShareData(e.target.checked)} />
              Share uploaded driving data with Asius for training
            </label>
            <p>Private recordings are encrypted. Sharing allows Asius to decrypt your uploaded recordings and use them to improve openpilot. Cabin video is only recorded if you enable it above.</p>
            <Button variant="secondary" disabled={busy} onClick={() => setStep('mount')}>
              Back
            </Button>
            <Button variant="primary" disabled={disabled} onClick={() => void act('completeTraining', { version: status.trainingVersion, recordFront, shareDrivingData: shareData })}>
              {busy ? 'Saving…' : 'Finish setup'}
            </Button>
          </>
        )}
        {!connected && status ? <p role="status">Reconnect to the device to continue. Your accepted terms are saved on the device.</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </section>
  )
}
