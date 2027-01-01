import { ArrowLeft, ExternalLink, LoaderCircle, ScanFace, UserCheck } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import type { DeviceHomeInfo } from './device-home.tsx'
import { DeviceView } from './device-view.tsx'
import { deviceErrorMessage } from './device-errors.ts'
import { OnboardingStatus, ProgramOnboarding, type OnboardingPage } from './device-methods.ts'
import { SHARE_DATA_DESCRIPTION } from './settings-format.tsx'
import { DeviceLights } from './setup-steps.tsx'
import { shareWithAsius } from './asius-sharing.ts'
import { Button, ToggleRow } from './ui.tsx'
import './onboarding.css'

/** Light patterns shown in the initial tutorial so users know what each v0 indicator means. */
export const DEVICE_LIGHTS_PAGE: OnboardingPage = {
  id: 'device-lights',
  kind: 'info',
  title: 'Device lights',
  items: [],
  lights: [
    { pattern: 'comet-blue', title: 'Starting', description: 'Booting, building, or starting software.' },
    { pattern: 'blue', title: 'Ready', description: 'Standing by or ready to engage when driving.' },
    { pattern: 'purple', title: 'Setup required', description: 'Finish setup in the Asius app before engaging.' },
    { pattern: 'cyan', title: 'Calibrating', description: 'Drive normally while the cameras calibrate. The lights fill up as it progresses.' },
    { pattern: 'green', title: 'Engaged', description: 'openpilot is actively assisting with steering and speed.' },
    { pattern: 'blink-orange', title: 'Pay attention', description: 'Driver monitoring alert. Look back at the road.' },
    { pattern: 'blink-red', title: 'Take over or fault', description: 'Take manual control immediately, or check the app.' },
  ],
}

/** Fresh face detection from the program's driver monitoring, or undefined when unknown. */
export const faceDetected = (home: DeviceHomeInfo, now = Date.now()) => {
  const state = home.liveState
  if (!home.connected || !state?.receivedAt || now - state.receivedAt > 5000) return undefined
  const face = state.services?.driverMonitoringState?.visionPolicyState?.faceDetected
  return typeof face === 'boolean' ? face : undefined
}

function PageLink({ link }: { link: { label: string; url: string } }) {
  return (
    <a className="setup-link" href={link.url} target="_blank" rel="noreferrer">
      {link.label}
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  )
}

function Items({ items }: { items: string[] }) {
  if (!items.length) return null
  return (
    <ul className="setup-items">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  )
}

/** The cabin camera check. The program runs driver monitoring while IsDriverViewEnabled is on. */
function CabinCheck({ client, device, home, video, networkConnected, face, skipped }: { client: AppClient; device: string; home: DeviceHomeInfo; video: boolean; networkConnected: boolean; face?: boolean; skipped: boolean }) {
  const status = face === true ? 'Face detected' : skipped ? 'Check skipped' : face === false ? 'Face not detected' : 'Waiting for the cabin camera'
  const hint = face === true ? 'The camera has a clear view of the driver.' : skipped ? 'Continue setup. You can verify the camera view later.' : 'Sit in the driver seat and look ahead.'
  return (
    <div className={`setup-camera ${face === true ? 'is-detected' : skipped ? 'is-skipped' : ''}`}>
      {video ? (
        <div className="setup-camera-video">
          <DeviceView client={client} device={device} networkConnected={networkConnected} home={home} camera="driver" onControls={() => {}} />
        </div>
      ) : (
        <div className="setup-camera-placeholder" aria-hidden="true">
          {face === true ? <UserCheck size={48} /> : <ScanFace size={48} />}
        </div>
      )}
      <div className="setup-camera-status" role="status" aria-live="polite">
        <span className="setup-camera-dot" aria-hidden="true" />
        <span>
          <strong>{status}</strong>
          <small>{hint}</small>
        </span>
      </div>
    </div>
  )
}

type Props = {
  client: AppClient
  device: string
  status: OnboardingStatus
  home: DeviceHomeInfo
  connected: boolean
  /** The device has internet, so Live video can run. */
  networkConnected: boolean
  onChange: (status: OnboardingStatus) => void
}

/** Program terms and training. The installed program provides the pages with getOnboarding. */
export function ProgramSetup(props: Props) {
  const { client, device } = props
  const [content, setContent] = useState<ProgramOnboarding>()
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadAttempt retries the request
  useEffect(() => {
    let current = true
    setLoadError('')
    client
      .callMethod(device, 'getOnboarding')
      .then((value) => {
        if (current) setContent(ProgramOnboarding.parse(value))
      })
      .catch((failure) => {
        if (current) setLoadError(deviceErrorMessage(failure))
      })
    return () => {
      current = false
    }
  }, [client, device, loadAttempt])
  return <SetupFlow {...props} content={content} loadError={loadError} onRetry={() => setLoadAttempt((value) => value + 1)} />
}

/** Renders the program's pages: terms first, then each training page in order. */
export function SetupFlow({
  client,
  device,
  status,
  home,
  connected,
  networkConnected,
  onChange,
  content,
  loadError = '',
  onRetry,
  initialPage = 0,
}: Props & { content?: ProgramOnboarding; loadError?: string; onRetry?: () => void; initialPage?: number }) {
  const [page, setPage] = useState(initialPage)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recordFront, setRecordFront] = useState(false)
  const [shareData, setShareData] = useState(false)
  const [faceSeen, setFaceSeen] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const rawPages = content?.training.pages ?? []
  const programName = home.stack?.name
  // Include the Asius v0 light guide for openpilot before the cabin check when the installed build does not supply one.
  const pages = (() => {
    if (programName !== 'openpilot' || !rawPages.length || rawPages.some((item) => item.lights?.length)) return rawPages
    const cabinIndex = rawPages.findIndex((item) => item.kind === 'cabin-check')
    if (cabinIndex < 0) return rawPages
    return [...rawPages.slice(0, cabinIndex), DEVICE_LIGHTS_PAGE, ...rawPages.slice(cabinIndex)]
  })()
  const showTerms = !status.termsAccepted
  const current: OnboardingPage | undefined = showTerms ? undefined : pages[Math.min(page, pages.length - 1)]
  const cabin = current?.kind === 'cabin-check'
  const face = faceDetected(home)
  useEffect(() => {
    if (cabin && face) setFaceSeen(true)
  }, [cabin, face])
  // Driver view runs only while the check is shown. Leaving the page or the flow turns it off.
  const driverView = useRef({ client, device })
  driverView.current = { client, device }
  useEffect(() => {
    if (!cabin || !connected) return
    const { client, device } = driverView.current
    const save = (enabled: boolean) => client.callMethod(device, 'setParams', { params: { IsDriverViewEnabled: enabled } })
    void save(true).catch((failure) => setError(deviceErrorMessage(failure)))
    return () => void save(false).catch(() => {})
  }, [cabin, connected])
  const act = async (onboarding: { termsVersion?: string; trainingVersion?: string; recordFront?: boolean }) => {
    setBusy(true)
    setError('')
    try {
      onChange(OnboardingStatus.parse(await client.callMethod(device, 'setOnboarding', { onboarding })))
      return true
    } catch (failure) {
      setError(deviceErrorMessage(failure))
      return false
    } finally {
      setBusy(false)
    }
  }
  const eyebrow = programName ? `Set up ${programName}` : 'Set up the installed software'
  const disabled = busy || !connected
  const total = pages.length + 1
  const step = showTerms ? 1 : Math.min(page, pages.length - 1) + 2
  let body: ReactNode
  let actions: ReactNode
  if (!content) {
    body = loadError ? (
      <p className="app-notice is-error" role="alert">
        {loadError}
      </p>
    ) : (
      <p className="setup-loading" role="status">
        <LoaderCircle size={18} className="animate-spin" aria-hidden="true" /> Loading setup
      </p>
    )
    actions = loadError ? (
      <Button variant="primary" className="w-full" onClick={onRetry}>
        Try again
      </Button>
    ) : null
  } else if (showTerms) {
    body = (
      <>
        <h1>{content.terms.title}</h1>
        <Items items={content.terms.items} />
        <PageLink link={{ label: `Read the ${content.terms.title}`, url: content.terms.url }} />
        <label className="setup-accept">
          <input type="checkbox" checked={accepted} disabled={disabled} onChange={(event) => setAccepted(event.target.checked)} />
          <span>I accept the {content.terms.title}.</span>
        </label>
      </>
    )
    actions = (
      <Button variant="primary" className="w-full" disabled={disabled || !accepted} onClick={() => void act({ termsVersion: content.terms.version }).then((done) => done && setPage(0))}>
        {busy ? 'Saving…' : 'Accept and continue'}
      </Button>
    )
  } else if (current) {
    const index = pages.indexOf(current)
    const last = index === pages.length - 1
    const back =
      index > 0 ? (
        <Button variant="secondary" className="setup-back" aria-label="Back" title="Back" disabled={busy} onClick={() => setPage(index - 1)}>
          <ArrowLeft size={20} aria-hidden="true" />
        </Button>
      ) : null
    const next = () => {
      setError('')
      setPage(index + 1)
    }
    const finish = async () => {
      if (shareData) {
        setBusy(true)
        setError('')
        try {
          await shareWithAsius((method, params) => client.callMethod(device, method, params))
        } catch (failure) {
          setError(deviceErrorMessage(failure))
          return
        } finally {
          setBusy(false)
        }
      }
      await act({ trainingVersion: content.training.version, recordFront })
    }
    body = (
      <>
        <h1>{current.title}</h1>
        <Items items={current.items} />
        {current.lights?.length ? (
          <ul className="setup-lights" aria-label="Device light guide">
            {current.lights.map((light) => (
              <li key={light.pattern}>
                <DeviceLights pattern={light.pattern} label={light.title} />
                <div>
                  <strong>{light.title}</strong>
                  <small>{light.description}</small>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {current.kind === 'cabin-check' ? <CabinCheck client={client} device={device} home={home} video={!!home.features?.live && networkConnected} networkConnected={networkConnected} face={face} skipped={skipped} /> : null}
        {current.kind === 'record-front' ? (
          <div className="app-list">
            <ToggleRow label="Record cabin camera video" checked={recordFront} disabled={disabled} onChange={setRecordFront} />
            <ToggleRow label="Share data with Asius" description={SHARE_DATA_DESCRIPTION} checked={shareData} disabled={disabled} onChange={setShareData} />
          </div>
        ) : null}
        {current.link ? <PageLink link={current.link} /> : null}
      </>
    )
    const ready = current.kind !== 'cabin-check' || faceSeen || skipped
    actions = (
      <>
        <div className="setup-actions">
          {back}
          <Button variant="primary" disabled={disabled || !ready} onClick={last ? () => void finish() : next}>
            {busy ? 'Saving…' : last ? 'Finish setup' : 'Next'}
          </Button>
        </div>
        {current.kind === 'cabin-check' && !faceSeen && !skipped ? (
          <Button className="setup-skip" disabled={disabled} onClick={() => setSkipped(true)}>
            Skip this check
          </Button>
        ) : null}
      </>
    )
  } else {
    // A program without training pages completes setup after its terms.
    body = <h1>{programName ? `${programName} is ready` : 'Setup is ready'}</h1>
    actions = (
      <Button variant="primary" className="w-full" disabled={disabled} onClick={() => void act({ trainingVersion: content.training.version, recordFront: false })}>
        {busy ? 'Saving…' : 'Finish setup'}
      </Button>
    )
  }
  return (
    <section className="device-setup" aria-label="Software setup">
      <div className="setup-content">
        <div className="setup-progress">
          <p className="setup-eyebrow">{eyebrow}</p>
          {content ? (
            <ol aria-label={`Step ${step} of ${total}`}>
              {Array.from({ length: total }, (_, index) => (
                <li key={index} className={index < step ? 'is-done' : ''} />
              ))}
            </ol>
          ) : null}
        </div>
        {body}
        {!connected ? <p role="status" className="settings-hint">Connect to the device to continue. The device keeps your accepted terms.</p> : null}
        {error ? (
          <p className="app-notice is-error" role="alert">
            {error}
          </p>
        ) : null}
        {actions ? <div className="setup-footer">{actions}</div> : null}
      </div>
    </section>
  )
}
