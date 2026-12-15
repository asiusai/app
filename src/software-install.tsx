import { useState, type FormEvent } from 'react'
import { LoaderCircle, Package } from 'lucide-react'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button } from './ui.tsx'
import { busyMessage, busyReason, methodUnavailable } from './device-errors.ts'
import type { SoftwareInstall } from './openpilot-methods.ts'

/** Accept only remote Git URLs. The device clones them with git. */
export const validRepositoryUrl = (value: string) => /^(https:\/\/[^\s/@]+\/\S+|ssh:\/\/\S+@[^\s/]+\/\S+|[\w.-]+@[\w.-]+:\S+)$/.test(value.trim())

export const installErrorMessage = (error: unknown) => {
  const busy = busyReason(error)
  if (busy) return busyMessage(busy)
  if (methodUnavailable(error)) return 'This device cannot install software. Update VamOS first.'
  const message = error instanceof Error ? error.message : String(error)
  if (/launch\.sh/i.test(message)) return 'The repository has no launch.sh file in its root folder. The device removed the download.'
  if (/clone|git|repository|not found|could not read|authentication/i.test(message)) return `The device could not download the repository. ${message}`
  return message
}

type Props = {
  install: (url: string, branch?: string) => Promise<unknown>
  connected: boolean
  busy?: string
  /** Install progress from the device live state. */
  progress?: SoftwareInstall | null
  onInstalled: () => void
}

/** The device has no software. The user enters a Git repository to install. There is no default. */
export function ChooseSoftware({ install, connected, busy, progress, onInstalled }: Props) {
  const [url, setUrl] = useState('')
  const [branch, setBranch] = useState('')
  const [state, setState] = useState<'idle' | 'installing' | 'waiting'>('idle')
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!validRepositoryUrl(url)) {
      setError('Enter the full Git URL of the repository, for example one that starts with https://.')
      return
    }
    setState('installing')
    setError('')
    try {
      await install(url.trim(), branch.trim() || undefined)
      setState('idle')
      onInstalled()
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      if (/timed out/i.test(message)) {
        setState('waiting')
        onInstalled()
        return
      }
      setState('idle')
      setError(installErrorMessage(failure))
    }
  }
  const deviceInstalling = progress?.state === 'installing'
  const working = state !== 'idle' || deviceInstalling
  // A failure the device reports, for example after the app reconnected during a long download.
  const reportedError = state === 'idle' && !error && progress?.state === 'failed' && progress.error ? installErrorMessage(new Error(progress.error)) : ''
  return (
    <section className="settings-page software-choose" aria-labelledby="choose-software-title">
      <div className="flex items-center gap-3">
        <span className="app-row-icon grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--sheet-raised)]">
          <Package size={21} />
        </span>
        <div>
          <h2 id="choose-software-title" className="text-lg font-semibold">
            Choose software
          </h2>
          <p className="settings-hint">This device has no software. Enter the Git repository of the program to install.</p>
        </div>
      </div>
      <form className="grid gap-[var(--group-gap,12px)]" onSubmit={(event) => void submit(event)}>
        <SettingsField label="Repository URL" htmlFor="software-url" hint="The repository must have a launch.sh file in its root folder.">
          <SettingsInput id="software-url" value={url} onChange={(event) => setUrl(event.target.value)} disabled={working} autoComplete="off" autoCapitalize="off" spellCheck={false} inputMode="url" maxLength={2048} required />
        </SettingsField>
        <SettingsField label="Branch (optional)" htmlFor="software-branch" hint="Leave empty to use the default branch of the repository.">
          <SettingsInput id="software-branch" value={branch} onChange={(event) => setBranch(event.target.value)} disabled={working} autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={255} />
        </SettingsField>
        <Button type="submit" variant="primary" className="w-full" disabled={!connected || working || !!busy || !url.trim()}>
          {working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}
          {working ? 'Installing…' : 'Install'}
        </Button>
      </form>
      {deviceInstalling && progress?.url ? (
        <p className="settings-hint break-all" role="status">
          Installing {progress.url}
          {progress.branch ? ` (${progress.branch})` : ''}
        </p>
      ) : null}
      {state === 'installing' || (deviceInstalling && state === 'idle') ? (
        <p className="settings-hint" role="status">
          The device downloads the repository. This can take several minutes. Keep the device powered and connected.
        </p>
      ) : state === 'waiting' ? (
        <p className="settings-hint" role="status">
          The device is still installing. This page changes when the software is ready.
        </p>
      ) : null}
      {!connected ? <p className="settings-hint">Connect to the device to install software.</p> : busy ? <p className="settings-hint">{busyMessage(busy)}</p> : null}
      {error || reportedError ? (
        <p className="app-notice is-error" role="alert">
          {error || reportedError}
        </p>
      ) : null}
    </section>
  )
}
