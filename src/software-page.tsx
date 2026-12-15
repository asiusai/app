import { useState } from 'react'
import { SettingsField } from './settings-fields.tsx'
import { softwareUpdateActive } from './device-status.ts'
import { Download, GitBranch, HardDrive, LoaderCircle, Package, RefreshCw, Trash2 } from 'lucide-react'
import { SoftwareErrorNotice } from './software-error.tsx'
import { Button, Select } from './ui.tsx'
import { displayMinute } from './settings-format.tsx'
import { softwareName } from './device-home.tsx'
import { busyMessage, deviceErrorMessage, methodUnavailable } from './device-errors.ts'
import type { AppSession } from './use-app-session.ts'

type Session = Pick<AppSession, 'busyRestricted' | 'deviceBusy' | 'deviceControlsDisabled' | 'deviceHome' | 'features' | 'settings' | 'callMethod' | 'forgetDevice' | 'refreshCapabilities' | 'setMode' | 'to'>

const icon = (Icon: typeof Package) => (
  <span className="app-row-icon grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--sheet-raised)]">
    <Icon size={21} />
  </span>
)

/** The installed program from the device's software.json, with the uninstall action. */
function InstalledSoftware({ session }: { session: Session }) {
  const { deviceHome, busyRestricted } = session
  const software = deviceHome.software
  const [state, setState] = useState('')
  const [error, setError] = useState('')
  async function uninstall() {
    if (!window.confirm('Uninstall the software from this device? The device stops the program and deletes its files. Settings, Wi-Fi and paired apps stay.')) return
    setState('Uninstalling…')
    setError('')
    try {
      await session.callMethod('uninstallSoftware')
      await session.refreshCapabilities()
    } catch (failure) {
      setError(deviceErrorMessage(failure))
    } finally {
      setState('')
    }
  }
  if (software === undefined) return null
  const program = deviceHome.program
  return (
    <section className="app-card" aria-label="Installed software">
      <div className="flex items-center gap-3">
        {icon(Package)}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{software ? (program?.name ?? softwareName(software)) : 'No software installed'}</div>
          <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">{software ? (program ? `Running${program.version ? ` · ${program.version}` : ''}` : 'Not running') : 'Choose a program to install from a Git repository.'}</div>
        </div>
      </div>
      {software ? (
        <dl className="grid gap-2 rounded-xl bg-[var(--sheet-raised)] px-3.5 py-3 text-sm [&>div]:flex [&>div]:items-start [&>div]:justify-between [&>div]:gap-4 [&_dt]:text-[var(--sheet-muted)] [&_dd]:min-w-0 [&_dd]:text-right">
          <div>
            <dt>Repository</dt>
            <dd className="grid">
              <span className="font-medium">{softwareName(software)}</span>
              {software.url !== `https://github.com/${softwareName(software)}` ? <small className="break-all text-[var(--sheet-muted)]">{software.url}</small> : null}
            </dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd className="flex items-center gap-1.5 font-medium">
              <GitBranch size={14} aria-hidden="true" />
              {software.branch || 'Default branch'}
            </dd>
          </div>
          {software.installedAt ? (
            <div>
              <dt>Installed</dt>
              <dd>{displayMinute(software.installedAt)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {software ? (
        <Button variant="danger" className="w-full" onClick={() => void uninstall()} disabled={busyRestricted || !!state}>
          {state ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
          {state || 'Uninstall'}
        </Button>
      ) : (
        <Button variant="primary" className="w-full" onClick={() => session.setMode('overview')}>
          Choose software
        </Button>
      )}
      {error ? (
        <p className="app-notice is-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}

/** VamOS version and system update. */
function SystemUpdate({ session }: { session: Session }) {
  const { deviceHome, busyRestricted, deviceControlsDisabled } = session
  const osUpdate = deviceHome.osUpdate ?? undefined
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const progress = typeof osUpdate?.progress === 'number' && ['writing', 'verified', 'ready'].includes(osUpdate.state ?? '') ? Math.round(osUpdate.progress) : undefined
  const [found, setFound] = useState(false)
  const installable = found || osUpdate?.state === 'verified'
  async function run(action: 'check' | 'install') {
    setBusy(action)
    setError('')
    setResult('')
    try {
      const reply = (await session.callMethod(action === 'check' ? 'checkOsUpdate' : 'installOsUpdate')) as { version?: string | null; update?: unknown } | null
      if (action === 'check') {
        const update = reply?.update
        const version = typeof update === 'string' ? update : update && typeof update === 'object' && typeof (update as { version?: unknown }).version === 'string' ? (update as { version: string }).version : ''
        setFound(!!update)
        setResult(update ? `VamOS ${version || 'update'} is available.` : 'VamOS is up to date.')
      } else setFound(false)
    } catch (failure) {
      setError(methodUnavailable(failure) ? 'This device cannot update VamOS from the app.' : deviceErrorMessage(failure))
    } finally {
      setBusy('')
    }
  }
  return (
    <section className="app-card" aria-label="VamOS">
      <div className="flex items-center gap-3">
        {icon(HardDrive)}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">VamOS {deviceHome.osVersion || ''}</div>
          {osUpdate?.state ? (
            <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">
              Update {osUpdate.version ? `${osUpdate.version} ` : ''}
              {osUpdate.phase || osUpdate.state}
            </div>
          ) : null}
        </div>
      </div>
      {progress !== undefined && progress < 100 ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--sheet-raised)]" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="VamOS update progress">
          <div className="h-full rounded-full bg-[var(--sheet-green)] transition-[width]" style={{ width: `${progress}%` }} />
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => void run('check')} disabled={deviceControlsDisabled || !!busy}>
          <RefreshCw size={16} className={busy === 'check' ? 'animate-spin' : ''} /> {busy === 'check' ? 'Checking…' : 'Check'}
        </Button>
        {installable ? (
          <Button variant="primary" className="flex-[1.5]" onClick={() => void run('install')} disabled={busyRestricted || !!busy}>
            <Package size={16} /> Install & restart
          </Button>
        ) : null}
      </div>
      {result ? <p role="status" className="text-sm text-[var(--sheet-muted)]">{result}</p> : null}
      {osUpdate?.state === 'failed' && osUpdate.error ? (
        <p className="app-notice is-error" role="alert">
          {osUpdate.error}
        </p>
      ) : null}
      {error ? (
        <p className="app-notice is-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}

/** Updates of the installed program, when it provides them. */
function ProgramUpdates({ session }: { session: Session }) {
  const { busyRestricted, settings } = session
  const {
    availableBranches,
    softwareUpdate,
    softwareAction,
    softwareBusy,
    softwareCommit,
    softwareCurrentBranch,
    softwareDownloadAvailable,
    softwareFailure,
    softwareReleaseNotes,
    softwareTargetBranch,
    softwareUpdateAvailable,
    softwareVersion,
    softwareWaitingForInternet,
    updateProgress,
  } = settings
  const updating = softwareUpdateActive(softwareUpdate) || softwareUpdate.UpdaterState === 'checking...'
  return (
    <>
      <SoftwareErrorNotice error={softwareFailure} />
      <section className="app-card" aria-label="Program updates">
        <div className="flex items-center gap-3">
          {icon(Download)}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{softwareVersion}</div>
            <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-[var(--sheet-muted)]">
              <GitBranch size={13} /> {softwareCurrentBranch}
              {softwareCommit ? ` · ${softwareCommit}` : ''}
            </div>
          </div>
          <span className={`app-badge ${softwareFailure ? 'is-error' : softwareUpdateAvailable ? 'is-info' : softwareWaitingForInternet ? '' : softwareDownloadAvailable ? 'is-warning' : 'is-ok'}`}>
            {updating
              ? String(softwareUpdate.UpdaterState).replaceAll('.', '')
              : softwareFailure
                ? 'Update failed'
                : softwareUpdateAvailable
                  ? 'Ready'
                  : softwareWaitingForInternet
                    ? 'Waiting for internet'
                    : softwareDownloadAvailable
                      ? 'Available'
                      : 'Up to date'}
          </span>
        </div>

        {updateProgress !== undefined ? (
          <div>
            <div className="mb-2 flex justify-between text-xs text-[var(--sheet-muted)]">
              <span>Updating software</span>
              <span>{updateProgress}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--sheet-raised)]">
              <div className="h-full rounded-full bg-[var(--sheet-green)] transition-[width]" style={{ width: `${updateProgress}%` }} />
            </div>
          </div>
        ) : null}

        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => void softwareAction('check', 'checkSoftwareUpdate')} disabled={busyRestricted || !!softwareBusy || updating}>
            <RefreshCw size={16} className={softwareBusy === 'check' ? 'animate-spin' : ''} /> {softwareBusy === 'check' ? 'Checking…' : 'Check'}
          </Button>
          {softwareUpdateAvailable ? (
            <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('install', 'installSoftwareUpdate')} disabled={busyRestricted || !!softwareBusy || updating}>
              <Package size={16} /> Install & restart
            </Button>
          ) : softwareDownloadAvailable ? (
            <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('download', 'downloadSoftwareUpdate')} disabled={busyRestricted || !!softwareBusy || updating}>
              <Download size={16} /> {softwareBusy === 'download' ? 'Starting…' : 'Download'}
            </Button>
          ) : null}
        </div>

        <div className="border-t border-[var(--sheet-border)] pt-3 text-xs text-[var(--sheet-muted)]">Last checked: {displayMinute(softwareUpdate.UpdaterLastFetchTime ?? softwareUpdate.LastUpdateTime)}</div>
      </section>

      <SettingsField label="Update branch">
        <Select
          ariaLabel="Update branch"
          value={softwareTargetBranch}
          onChange={(branch) => {
            if (branch !== softwareTargetBranch) void softwareAction('branch', 'setUpdateBranch', { branch })
          }}
          disabled={busyRestricted || !!softwareBusy || updating}
          options={(availableBranches.length ? availableBranches : [softwareTargetBranch]).map((branch) => ({ value: branch, label: branch }))}
        />
      </SettingsField>

      {softwareReleaseNotes.length ? (
        <section>
          <div>
            {softwareReleaseNotes.map((block, index) =>
              block.kind === 'h1' ? (
                <h3 key={index} className="mb-2 mt-5 text-lg font-semibold text-[var(--sheet-text)] first:mt-0">
                  {block.text}
                </h3>
              ) : block.kind === 'h2' ? (
                <h4 key={index} className="mb-1.5 mt-4 text-base font-semibold text-[var(--sheet-text)]">
                  {block.text}
                </h4>
              ) : block.kind === 'h3' ? (
                <h5 key={index} className="mb-1 mt-3 text-sm font-semibold text-[var(--sheet-label)]">
                  {block.text}
                </h5>
              ) : block.kind === 'li' ? (
                <div key={index} className="flex gap-2 py-0.5 text-sm leading-5 text-[var(--sheet-muted)]">
                  <span className="text-[var(--sheet-dim)]">•</span>
                  <span>{block.text}</span>
                </div>
              ) : (
                <p key={index} className="mb-2 text-sm leading-5 text-[var(--sheet-muted)]">
                  {block.text}
                </p>
              ),
            )}
          </div>
        </section>
      ) : null}
    </>
  )
}

export function SoftwareSettings({ session }: { session: Session }) {
  const { busyRestricted, deviceBusy, features } = session
  const [resetState, setResetState] = useState('')
  const [resetError, setResetError] = useState('')
  async function factoryReset() {
    const device = session.to
    if (!window.confirm('Factory reset this device? This erases installed software, local recordings, settings, saved networks and SSH keys. All apps lose device access. Pair again after it restarts.')) return
    setResetState('Resetting…')
    setResetError('')
    try {
      const result = (await session.callMethod('factoryReset')) as { success: number; error?: string }
      if (result.success !== 1) throw new Error(result.error || 'The device rejected the reset.')
      setResetState('Reset requested. Pair again after the device restarts.')
    } catch (error) {
      setResetState('')
      setResetError(deviceErrorMessage(error))
      return
    }
    try {
      await session.forgetDevice(device)
    } catch {
      setResetError('The reset was requested. Remove the saved device from this app before pairing again.')
    }
  }
  return (
    <section className="device-settings-section" aria-label="Software settings">
      <div className="settings-page">
        {deviceBusy ? <p className="settings-hint">{busyMessage(deviceBusy)}</p> : null}
        <InstalledSoftware session={session} />
        {features.updates ? <ProgramUpdates session={session} /> : null}
        <SystemUpdate session={session} />
        <section className="settings-footer">
          <Button variant="danger" className="w-full" onClick={() => void factoryReset()} disabled={busyRestricted || !!resetState}>
            Factory reset
          </Button>
          {resetState && <p role="status">{resetState}</p>}
          {resetError && <p role="alert">{resetError}</p>}
        </section>
      </div>
    </section>
  )
}
