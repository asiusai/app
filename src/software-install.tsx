import { type ReactNode, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, FolderGit2, GitBranch, LoaderCircle, Package, RotateCcw, Wifi, ArrowLeft } from 'lucide-react'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button, Select } from './ui.tsx'
import { busyMessage, busyReason, methodUnavailable } from './device-errors.ts'
import type { StackBranches, StackInstall } from './device-methods.ts'
import { softwareName } from './device-home.tsx'
import './onboarding.css'

/** The first choice on the page. The device expands `owner/repository` to a GitHub URL. */
export const DEFAULT_REPOSITORY = 'asiusai/openpilot'
/** Default branch offered for the built-in openpilot option. Other repositories use their Git default branch. */
export const DEFAULT_BRANCH = 'release'

export const defaultBranchFor = (source: 'default' | 'other', result: StackBranches) =>
  source === 'default' && result.branches.includes(DEFAULT_BRANCH) ? DEFAULT_BRANCH : (result.default ?? result.branches[0])

/** The formats the VamOS agent accepts: GitHub `owner/repository` or an https Git URL. */
export const validRepository = (value: string) => {
  const text = value.trim()
  return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(text) || (/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9._~/-]+$/.test(text) && !text.includes('..'))
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Device messages are for people: the app shows them as they are and matches only error codes. */
export const installErrorMessage = (error: unknown) => {
  const busy = busyReason(error)
  if (busy) return busyMessage(busy)
  if (methodUnavailable(error)) return 'This device cannot install software. Update VamOS first.'
  return message(error)
}

export const branchErrorMessage = (error: unknown) => {
  const busy = busyReason(error)
  if (busy) return busyMessage(busy)
  if (methodUnavailable(error)) return 'This device cannot read branches. Update VamOS first.'
  const text = message(error)
  if (/could not read Username|Authentication failed/i.test(text)) return 'Repository not found or private. Check the name and make sure it is public.'
  return text
}

type Lookup = { repository: string } & ({ state: 'loading' } | { state: 'ready'; result: StackBranches } | { state: 'error'; error: string; detail: string })
type Target = { url: string; branch?: string }

type Props = {
  install: (url: string, branch?: string) => Promise<unknown>
  /** The agent's getStackBranches. */
  branches: (url: string) => Promise<StackBranches>
  connected: boolean
  busy?: string
  /** Install progress from the device live state. */
  progress?: StackInstall | null
  onInstalled: () => void
  /** Back to the Wi-Fi step of the setup. */
  onNetwork?: () => void
}

/** The device has no software. The user chooses a repository and a branch, then installs it. */
export function ChooseSoftware({ install, branches, connected, busy, progress, onInstalled, onNetwork }: Props) {
  const [source, setSource] = useState<'default' | 'other'>('default')
  const [url, setUrl] = useState('')
  const [lookup, setLookup] = useState<Lookup>()
  const [reload, setReload] = useState(0)
  const [choice, setChoice] = useState<{ repository: string; branch: string }>()
  const [state, setState] = useState<'idle' | 'installing' | 'waiting'>('idle')
  const [target, setTarget] = useState<Target>()
  const [error, setError] = useState<{ message: string; detail: string }>()
  const [dismissed, setDismissed] = useState<string | null>()
  const cache = useRef(new Map<string, StackBranches>())
  const load = useRef(branches)
  load.current = branches
  const repository = source === 'default' ? DEFAULT_REPOSITORY : url.trim()
  const valid = validRepository(repository)

  useEffect(() => {
    if (!valid || !connected) return
    const cached = cache.current.get(repository)
    if (cached) {
      setLookup({ repository, state: 'ready', result: cached })
      return
    }
    let cancelled = false
    const immediate = source !== 'other' || reload > 0
    if (immediate) setLookup({ repository, state: 'loading' })
    const timer = setTimeout(
      () => {
        setLookup({ repository, state: 'loading' })
        load
          .current(repository)
          .then((result) => {
            if (cancelled) return
            if (!result.branches.length) {
              setLookup({ repository, state: 'error', error: 'The repository has no branches.', detail: '' })
              return
            }
            cache.current.set(repository, result)
            setLookup({ repository, state: 'ready', result })
          })
          .catch((failure: unknown) => {
            if (!cancelled) setLookup({ repository, state: 'error', error: branchErrorMessage(failure), detail: message(failure) })
          })
      },
      immediate ? 0 : 600,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [repository, valid, connected, source, reload])

  const current = lookup?.repository === repository ? lookup : undefined
  const result = current?.state === 'ready' ? current.result : undefined
  const defaultBranch = result ? defaultBranchFor(source, result) : undefined
  const branch = result ? (choice?.repository === repository && result.branches.includes(choice.branch) ? choice.branch : defaultBranch) : undefined
  const orderedBranches = result ? (defaultBranch ? [defaultBranch, ...result.branches.filter((name) => name !== defaultBranch)] : result.branches) : []

  const run = async (next: Target) => {
    setTarget(next)
    setState('installing')
    setError(undefined)
    setDismissed(progress?.error ?? null)
    try {
      await install(next.url, next.branch)
      setState('idle')
      onInstalled()
    } catch (failure) {
      if (/timed out/i.test(message(failure))) {
        setState('waiting')
        onInstalled()
        return
      }
      setState('idle')
      setError({ message: installErrorMessage(failure), detail: message(failure) })
    }
  }

  const deviceInstalling = progress?.state === 'installing'
  // A failure the device reports, for example after the app reconnected during a long download.
  const reported = state === 'idle' && !error && progress?.state === 'failed' && progress.error && progress.error !== dismissed ? { message: installErrorMessage(new Error(progress.error)), detail: progress.error } : undefined
  const failure = state === 'idle' ? (error ?? reported) : undefined
  const shown: Target | undefined = deviceInstalling && progress?.url ? { url: progress.url, branch: progress.branch ?? undefined } : (target ?? (progress?.url ? { url: progress.url, branch: progress.branch ?? undefined } : undefined))

  return (
    <section className="device-setup" aria-labelledby="choose-software-title">
      <div className="setup-content">
        <div className="setup-progress">
          <p className="setup-eyebrow">Setup</p>
          <ol aria-label="Step 2 of 2">
            <li className="is-done" />
            <li className="is-done" />
          </ol>
        </div>
        <header className="setup-header">
          <h1 id="choose-software-title">Choose software</h1>
          <p className="setup-lead">This device has no software. Choose a program to install from a Git repository.</p>
        </header>
        {state !== 'idle' || deviceInstalling ? (
          <InstallProgress target={shown} waiting={state === 'waiting'} />
        ) : failure ? (
          <InstallFailure
            target={shown}
            failure={failure}
            disabled={!connected || !!busy}
            onRetry={shown ? () => void run(shown) : undefined}
            onChange={() => {
              setError(undefined)
              setDismissed(progress?.error ?? null)
            }}
          />
        ) : (
          <>
            <div className="setup-options" role="radiogroup" aria-label="Software source">
              <SourceOption selected={source === 'default'} onSelect={() => setSource('default')} icon={<Package size={20} />} title="openpilot" detail={DEFAULT_REPOSITORY} />
              <SourceOption selected={source === 'other'} onSelect={() => setSource('other')} icon={<FolderGit2 size={20} />} title="Other Git repository" detail="owner/repository or an https:// URL">
                <SettingsField label="Repository" htmlFor="software-url" hint="The repository must have a launch.sh file in its root folder.">
                  <SettingsInput id="software-url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="owner/repository" autoComplete="off" autoCapitalize="off" spellCheck={false} inputMode="url" maxLength={2048} />
                  {repository && !valid ? (
                    <p className="app-notice is-error mt-2" role="alert">
                      Enter owner/repository or an https:// Git URL.
                    </p>
                  ) : null}
                </SettingsField>
              </SourceOption>
            </div>
            <SettingsField label="Branch" htmlFor={result ? 'software-branch' : undefined}>
              {!connected ? (
                <BranchPlaceholder>Connect to the device to read branches</BranchPlaceholder>
              ) : !repository ? (
                <BranchPlaceholder>Enter a repository first</BranchPlaceholder>
              ) : !valid ? (
                <BranchPlaceholder>Enter a valid repository first</BranchPlaceholder>
              ) : result && branch ? (
                <Select
                  id="software-branch"
                  ariaLabel="Branch"
                  value={branch}
                  onChange={(value) => setChoice({ repository, branch: value })}
                  options={orderedBranches.map((name) => ({ value: name, label: name === defaultBranch ? `${name} (default)` : name }))}
                />
              ) : current?.state === 'error' ? (
                <div className="software-branch-error" role="alert">
                  <p>{current.error}</p>
                  {current.detail && current.detail !== current.error ? (
                    <details>
                      <summary>Technical details</summary>
                      <p>{current.detail}</p>
                    </details>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => setReload((value) => value + 1)}>
                      <RotateCcw size={16} aria-hidden="true" />
                      Try again
                    </Button>
                    {onNetwork && !/not found or private/i.test(current.error) ? (
                      <Button variant="secondary" onClick={onNetwork}>
                        <Wifi size={16} aria-hidden="true" />
                        Wi-Fi
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <BranchPlaceholder busy>Reading branches…</BranchPlaceholder>
              )}
            </SettingsField>
            {busy ? (
              <p className="setup-step-status is-warning" role="status">
                {busyMessage(busy)}
              </p>
            ) : null}
            <div className="setup-footer">
              <div className="setup-actions">
                {onNetwork ? (
                  <Button variant="secondary" className="setup-back" aria-label="Back to Wi-Fi" title="Back to Wi-Fi" onClick={onNetwork}>
                    <ArrowLeft size={20} aria-hidden="true" />
                  </Button>
                ) : null}
                <Button variant="primary" disabled={!connected || !!busy || !result || !branch} onClick={() => result && branch && void run({ url: result.url, branch })}>
                  <Download size={18} aria-hidden="true" />
                  {`Install ${source === 'default' ? 'openpilot' : valid ? softwareName({ url: repository }) || 'software' : 'software'}`}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  )
}

function SourceOption({ selected, onSelect, icon, title, detail, children }: { selected: boolean; onSelect: () => void; icon: ReactNode; title: string; detail: string; children?: ReactNode }) {
  return (
    <div className={`setup-option ${selected ? 'is-selected' : ''}`}>
      <label className="setup-option-main">
        <input className="sr-only" type="radio" name="software-source" checked={selected} onChange={onSelect} />
        <span className="setup-option-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="setup-option-text">
          <strong>{title}</strong>
          <small>{detail}</small>
        </span>
        <span className="setup-option-mark" aria-hidden="true">
          {selected ? <Check size={14} strokeWidth={3} /> : null}
        </span>
      </label>
      {selected && children ? <div className="setup-option-fields">{children}</div> : null}
    </div>
  )
}

const BranchPlaceholder = ({ children, busy = false }: { children: ReactNode; busy?: boolean }) => (
  <div className="settings-input software-branch-placeholder" role="status">
    {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <GitBranch size={16} aria-hidden="true" />}
    {children}
  </div>
)

const TargetLine = ({ target }: { target?: Target }) =>
  target ? (
    <p className="software-progress-target">
      <span>{softwareName({ url: target.url })}</span>
      {target.branch ? (
        <span>
          <GitBranch size={13} aria-hidden="true" />
          {target.branch}
        </span>
      ) : null}
    </p>
  ) : null

function InstallProgress({ target, waiting }: { target?: Target; waiting: boolean }) {
  return (
    <div className="software-progress" role="status">
      <span className="software-progress-icon" aria-hidden="true">
        <LoaderCircle size={22} className="animate-spin" />
      </span>
      <div className="software-progress-body">
        <strong>Installing…</strong>
        <TargetLine target={target} />
        <span className="software-progress-bar" aria-hidden="true" />
        <p>{waiting ? 'The device is still installing. This page changes when the software is ready.' : 'The device downloads and installs the program. This can take several minutes. Keep the device powered and connected.'}</p>
      </div>
    </div>
  )
}

function InstallFailure({ target, failure, disabled, onRetry, onChange }: { target?: Target; failure: { message: string; detail: string }; disabled: boolean; onRetry?: () => void; onChange: () => void }) {
  return (
    <>
      <div className="software-progress is-error" role="alert">
        <span className="software-progress-icon" aria-hidden="true">
          <AlertTriangle size={20} />
        </span>
        <div className="software-progress-body">
          <strong>Installation failed</strong>
          <TargetLine target={target} />
          <p>{failure.message}</p>
          {failure.detail && failure.detail !== failure.message ? (
            <details>
              <summary>Technical details</summary>
              <p>{failure.detail}</p>
            </details>
          ) : null}
        </div>
      </div>
      <div className="setup-footer">
        <div className="setup-actions">
          <Button variant="secondary" onClick={onChange}>
            Change software
          </Button>
          {onRetry ? (
            <Button variant="primary" onClick={onRetry} disabled={disabled}>
              <RotateCcw size={16} aria-hidden="true" />
              Try again
            </Button>
          ) : null}
        </div>
      </div>
    </>
  )
}
