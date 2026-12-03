import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { OnboardingStatus } from './openpilot-methods.ts'
import { hostedServerUrls, normalizeServerUrls, serverUrls, usesHostedServices } from './server-urls.ts'
import { Button } from './ui.tsx'
import { configureServices, prepareRegistration, registerDevice, registrationOrigin, serviceTermsUrl, serviceTermsVersion } from './service-registration.ts'

export function ServiceRegistration({
  client,
  device,
  connected,
  status,
  registered,
  onRegistered,
  onComplete,
}: {
  client: AppClient
  device: string
  connected: boolean
  status: OnboardingStatus
  registered: boolean
  onRegistered: () => void
  onComplete: (status: OnboardingStatus) => void
}) {
  const [mode, setMode] = useState<'hosted' | 'custom' | 'local'>(serverUrls.api === hostedServerUrls.api && serverUrls.storage === hostedServerUrls.storage ? 'hosted' : serverUrls.api || serverUrls.storage ? 'custom' : 'local')
  const [urls, setUrls] = useState({ ...serverUrls })
  const nextStatus = useRef(status)
  const reload = useRef(false)
  const selectedUrls = mode === 'hosted' ? hostedServerUrls : mode === 'local' ? { api: '', storage: '' } : urls
  const hosted = usesHostedServices(selectedUrls)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState<{ challenge: string; proof: string }>()
  const [frameHeight, setFrameHeight] = useState(80)
  const frame = useRef<HTMLIFrameElement>(null)
  const alive = useRef(true)
  const complete = useRef(onRegistered)
  complete.current = () => {
    onRegistered()
    if (reload.current) window.location.reload()
    else onComplete(nextStatus.current)
  }
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!attempt) return
    const controller = new AbortController()
    let submitting = false
    const listener = (event: MessageEvent) => {
      if (event.origin !== new URL(registrationOrigin).origin || event.source !== frame.current?.contentWindow || event.data?.challenge !== attempt.challenge) return
      if (event.data.type === 'asius-verification-size') {
        if (event.data.height === 65 || event.data.height === 140) setFrameHeight(event.data.height + 10)
        return
      }
      if (event.data.type !== 'asius-verification' || submitting) return
      if (event.data.error || typeof event.data.token !== 'string' || !event.data.token) {
        setError('Verification expired or failed. Please retry.')
        setAttempt(undefined)
        return
      }
      submitting = true
      setBusy(true)
      void registerDevice(attempt.proof, event.data.token, controller.signal)
        .then(() => {
          if (!controller.signal.aborted) complete.current()
        })
        .catch((failure) => {
          if (!controller.signal.aborted) {
            setError(failure instanceof Error ? failure.message : 'Cannot enable services. Please retry.')
            setBusy(false)
            setAttempt(undefined)
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false)
        })
    }
    window.addEventListener('message', listener)
    const expiry = setTimeout(() => {
      setAttempt(undefined)
      setBusy(false)
      setError('Verification expired. Please retry.')
    }, 240_000)
    return () => {
      controller.abort()
      clearTimeout(expiry)
      window.removeEventListener('message', listener)
    }
  }, [attempt])
  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const selected = normalizeServerUrls(selectedUrls)
      if (!status.termsAccepted) nextStatus.current = OnboardingStatus.parse(await client.callMethod(device, 'acceptTerms', { version: status.termsVersion }))
      else nextStatus.current = status
      reload.current = await configureServices(client, device, selected)
      if (!usesHostedServices(selected) || registered) {
        if (reload.current) window.location.reload()
        else onComplete(nextStatus.current)
        return
      }
      const response = await fetch(`${registrationOrigin}/v1/registration/config`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error('Service activation is unavailable. Retry or choose Bluetooth only.')
      const config = await response.json()
      if (!config.configured) throw new Error('Service activation is not configured. Retry or choose Bluetooth only.')
      if (config.terms !== serviceTermsVersion) throw new Error('Update the app before enabling services.')
      const next = await prepareRegistration(client, device)
      if (alive.current) setAttempt(next)
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : 'Cannot enable services. Please retry.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return (
    <section className="device-setup" aria-label="Device services">
      <div className="setup-content">
        <p className="setup-eyebrow">Finish setting up your device</p>
        <h1>{status.termsAccepted ? 'Choose device services' : 'Terms and services'}</h1>
        {!status.termsAccepted ? (
          <>
            <p>You must accept the openpilot terms before driving.</p>
            <a className="setup-terms" href="https://comma.ai/terms" target="_blank" rel="noreferrer">
              Read the openpilot terms
            </a>
          </>
        ) : (
          <p>Driving setup is already saved. Hosted services require approval for this device key.</p>
        )}
        <fieldset className="grid gap-3" disabled={busy}>
          <legend className="mb-3 text-sm text-[var(--sheet-muted)]">Connection services</legend>
          {(
            [
              ['hosted', 'Asius services', 'Remote connection and 20 GB of storage.'],
              ['local', 'Bluetooth only', 'No relay or storage. No service registration required.'],
              ['custom', 'My own servers', 'Use your own relay and storage.'],
            ] as const
          ).map(([value, title, detail]) => (
            <label key={value} className="setup-choice">
              <SettingsInput
                type="radio"
                name="device-services"
                value={value}
                checked={mode === value}
                onChange={() => {
                  setMode(value)
                  setAttempt(undefined)
                  setAccepted(false)
                  setError('')
                }}
              />
              <span>
                {title}
                <small className="block text-sm text-[var(--sheet-muted)]">{detail}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {mode === 'custom' ? (
          <div className="grid gap-3">
            {(['api', 'storage'] as const).map((service) => (
              <SettingsField key={service} label={service === 'api' ? 'API URL' : 'Storage URL'} htmlFor={`device-service-${service}`}>
                <SettingsInput
                  id={`device-service-${service}`}
                  type="url"
                  value={urls[service]}
                  disabled={busy || !!attempt}
                  onChange={(event) => setUrls((current) => ({ ...current, [service]: event.target.value }))}
                  placeholder={hostedServerUrls[service]}
                />
              </SettingsField>
            ))}
            <p>Leave a service URL empty to disable it.</p>
          </div>
        ) : null}
        {hosted ? (
          <>
            <p>Unpreserved routes expire after 30 days. Preserved routes stay within your storage limit.</p>
            <a className="setup-terms" href={serviceTermsUrl} target="_blank" rel="noreferrer">
              Read the Asius Terms of Service
            </a>
          </>
        ) : null}
        {!status.termsAccepted || hosted ? (
          <label className="setup-choice">
            <SettingsInput type="checkbox" checked={accepted} disabled={busy || !!attempt} onChange={(event) => setAccepted(event.target.checked)} />
            <span>I accept {status.termsAccepted ? 'the Asius Terms of Service' : hosted ? 'the openpilot terms and Asius Terms of Service' : 'the openpilot terms'}.</span>
          </label>
        ) : null}
        <p className="text-[var(--sheet-muted)]">Accepting terms does not enable recording sharing.</p>
        {!connected ? <p role="status">Connect to the device over Bluetooth to enable services.</p> : null}
        {attempt ? <iframe ref={frame} title="Verify service activation" src={`${registrationOrigin}/v1/registration/verify?challenge=${attempt.challenge}`} style={{ width: '100%', height: frameHeight, border: 0 }} /> : null}
        {error ? <p role="alert">{error}</p> : null}
        <Button variant="primary" disabled={((!status.termsAccepted || hosted) && !accepted) || !connected || busy || !!attempt} onClick={() => void start()}>
          {busy ? 'Saving...' : attempt ? 'Complete verification' : !status.termsAccepted || hosted ? 'Accept and continue' : 'Continue'}
        </Button>
      </div>
    </section>
  )
}
