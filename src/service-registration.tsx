import { Bluetooth, Check, Cloud, LoaderCircle, Server } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { deviceErrorMessage } from './device-errors.ts'
import { hostedServerUrls, normalizeServerUrls, serverUrls, usesHostedServices } from './server-urls.ts'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button } from './ui.tsx'
import { configureServices, registrationOrigin, serviceTermsUrl, serviceTermsVersion } from './service-registration.ts'
import './onboarding.css'

type Mode = 'hosted' | 'local' | 'custom'

const OPTIONS = [
  { value: 'hosted', title: 'Asius services', detail: 'Remote access and 20 GB of storage.', Icon: Cloud },
  { value: 'local', title: 'Bluetooth only', detail: 'No remote access or storage.', Icon: Bluetooth },
  { value: 'custom', title: 'My own servers', detail: 'Self-hosted API and storage.', Icon: Server },
] as const

const initialMode = (): Mode => (serverUrls.api === hostedServerUrls.api && serverUrls.storage === hostedServerUrls.storage ? 'hosted' : serverUrls.api || serverUrls.storage ? 'custom' : 'local')

/**
 * Device-level service sign-up. A new registration needs a Cloudflare Turnstile check: the API frame
 * (`/v1/registration/verify?device=`) posts a token, and the device sends it with its signed registration request.
 */
export function ServiceRegistration({ client, device, connected, onRegistered }: { client: AppClient; device: string; connected: boolean; onRegistered: () => void }) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [urls, setUrls] = useState({ ...serverUrls })
  const reload = useRef(false)
  const selectedUrls = mode === 'hosted' ? hostedServerUrls : mode === 'local' ? { api: '', storage: '' } : urls
  const hosted = usesHostedServices(selectedUrls)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [frameHeight, setFrameHeight] = useState(75)
  const frame = useRef<HTMLIFrameElement>(null)
  const alive = useRef(true)
  const complete = useRef(onRegistered)
  complete.current = () => {
    onRegistered()
    if (reload.current) window.location.reload()
  }
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!verifying) return
    const controller = new AbortController()
    let submitting = false
    const listener = (event: MessageEvent) => {
      if (event.origin !== new URL(registrationOrigin).origin || event.source !== frame.current?.contentWindow || event.data?.device !== device) return
      if (event.data.type === 'asius-verification-size') {
        if (event.data.height === 65 || event.data.height === 140) setFrameHeight(event.data.height + 10)
        return
      }
      if (event.data.type !== 'asius-verification' || submitting) return
      if (event.data.error || typeof event.data.token !== 'string' || !event.data.token) {
        setError('Verification expired or failed. Try again.')
        setVerifying(false)
        return
      }
      submitting = true
      setBusy(true)
      void configureServices(client, device, hostedServerUrls, serviceTermsVersion, event.data.token)
        .then((changed) => {
          if (controller.signal.aborted) return
          reload.current = changed
          complete.current()
        })
        .catch((failure) => {
          if (controller.signal.aborted) return
          setError(deviceErrorMessage(failure) || 'Cannot enable services. Try again.')
          setVerifying(false)
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false)
        })
    }
    window.addEventListener('message', listener)
    // Turnstile tokens last 300 s.
    const expiry = setTimeout(() => {
      setVerifying(false)
      setBusy(false)
      setError('Verification expired. Try again.')
    }, 240_000)
    return () => {
      controller.abort()
      clearTimeout(expiry)
      window.removeEventListener('message', listener)
    }
  }, [verifying, client, device])
  const locked = busy || verifying
  const choose = (value: Mode) => {
    if (locked) return
    setMode(value)
    setAccepted(false)
    setError('')
  }
  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const selected = normalizeServerUrls(selectedUrls)
      if (!usesHostedServices(selected)) {
        reload.current = await configureServices(client, device, selected)
        if (reload.current) window.location.reload()
        return
      }
      const response = await fetch(`${registrationOrigin}/v1/registration/config`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error('Service sign-up is unavailable. Try again or choose Bluetooth only.')
      const config = await response.json()
      if (!config.configured) throw new Error('Service sign-up is not configured. Try again or choose Bluetooth only.')
      if (config.terms !== serviceTermsVersion) throw new Error('Asius services use other terms than this app. Update the app or try again later.')
      // The device registers when the verification frame posts its token.
      if (alive.current) setVerifying(true)
    } catch (failure) {
      if (alive.current) setError(deviceErrorMessage(failure) || 'Cannot enable services. Try again.')
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return (
    <section className="device-setup" aria-label="Device services">
      <div className="setup-content setup-services">
        <header className="setup-header">
          <h1>Connect your device</h1>
          <p className="setup-lead">Choose how this app reaches your device.</p>
        </header>
        <div className="setup-options" role="radiogroup" aria-label="Connection services">
          {OPTIONS.map(({ value, title, detail, Icon }) => {
            const selected = mode === value
            return (
              <div key={value} className={`setup-option ${selected ? 'is-selected' : ''}`}>
                <label className="setup-option-main">
                  <input className="sr-only" type="radio" name="device-services" value={value} checked={selected} disabled={locked} onChange={() => choose(value)} />
                  <span className="setup-option-icon" aria-hidden="true">
                    <Icon size={20} />
                  </span>
                  <span className="setup-option-text">
                    <strong>{title}</strong>
                    <small>{detail}</small>
                  </span>
                  <span className="setup-option-mark" aria-hidden="true">
                    {selected ? <Check size={14} strokeWidth={3} /> : null}
                  </span>
                </label>
                {value === 'custom' && selected ? (
                  <div className="setup-option-fields">
                    {(['api', 'storage'] as const).map((service) => (
                      <SettingsField key={service} label={service === 'api' ? 'API URL' : 'Storage URL'} htmlFor={`device-service-${service}`}>
                        <SettingsInput
                          id={`device-service-${service}`}
                          type="url"
                          inputMode="url"
                          autoCapitalize="off"
                          spellCheck={false}
                          value={urls[service]}
                          disabled={locked}
                          onChange={(event) => setUrls((current) => ({ ...current, [service]: event.target.value }))}
                          placeholder={hostedServerUrls[service]}
                        />
                      </SettingsField>
                    ))}
                    <p className="settings-hint">Leave a field empty to turn off that service.</p>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {hosted ? (
          <label className="setup-accept">
            <input type="checkbox" checked={accepted} disabled={locked} onChange={(event) => setAccepted(event.target.checked)} />
            <span>
              I accept the{' '}
              <a href={serviceTermsUrl} target="_blank" rel="noreferrer">
                Asius Terms of Service
              </a>
              .
            </span>
          </label>
        ) : null}
        {error ? (
          <p className="app-notice is-error" role="alert">
            {error}
          </p>
        ) : null}
        {!connected ? (
          <p className="settings-hint" role="status">
            Connect to the device over Bluetooth to continue.
          </p>
        ) : null}
        {verifying ? (
          <div className="setup-verify">
            <p className="settings-hint">Complete the check to finish.</p>
            <iframe ref={frame} title="Verify service sign-up" src={`${registrationOrigin}/v1/registration/verify?device=${encodeURIComponent(device)}`} style={{ height: frameHeight }} />
          </div>
        ) : null}
        <div className="setup-footer">
          <Button variant="primary" className="w-full" disabled={(hosted && !accepted) || !connected || locked} onClick={() => void start()}>
            {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}
            {busy ? 'Connecting…' : verifying ? 'Waiting for verification' : 'Continue'}
          </Button>
        </div>
      </div>
    </section>
  )
}
