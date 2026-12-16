import { useState } from 'react'
import { softwareUpdateActive } from './device-status.ts'
import { Download, GitBranch, HardDrive, LoaderCircle, Package, RefreshCw, Trash2 } from 'lucide-react'
import { SoftwareErrorNotice } from './software-error.tsx'
import { Button, Select } from './ui.tsx'
import { displayMinute } from './settings-format.tsx'
import { softwareName } from './device-home.tsx'
import { busyMessage, deviceErrorMessage, methodUnavailable } from './device-errors.ts'
import type { AppSession } from './use-app-session.ts'
import type { DeviceMethodResult } from './device-methods.ts'

type Session = Pick<AppSession, 'busyRestricted' | 'deviceBusy' | 'deviceControlsDisabled' | 'deviceHome' | 'features' | 'settings' | 'callMethod' | 'forgetDevice' | 'refreshCapabilities' | 'setMode' | 'to'>

const icon = (Icon: typeof Package) => (
  <span className="app-row-icon grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--sheet-raised)]">
    <Icon size={21} />
  </span>
)

/** One card for the installed program: identity, update status and actions, branch, details, and uninstall. */
function ProgramCard({ session }: { session: Session }) {
  const { deviceHome, busyRestricted, features, settings } = session
  const software = deviceHome.software
  const showUpdates = features.show.updates
  const updatesDisabled = busyRestricted || !features.updates
  const [uninstallState, setUninstallState] = useState('')
  const [uninstallError, setUninstallError] = useState('')
  async function uninstall() {
    if (!window.confirm('Uninstall the software from this device? The device stops the program and deletes its files. Settings, Wi-Fi and paired apps stay.')) return
    setUninstallState('Uninstalling…')
    setUninstallError('')
    try {
      await session.callMethod('uninstallSoftware')
      await session.refreshCapabilities()
    } catch (failure) {
      setUninstallError(deviceErrorMessage(failure))
    } finally {
      setUninstallState('')
    }
  }

  if (software === undefined && !showUpdates) return null

  if (software === null) {
    return (
      <section className="app-card" aria-label="Installed software">
        <div className="flex items-center gap-3">
          {icon(Package)}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">No software installed</div>
            <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">Choose a program to install from a Git repository.</div>
          </div>
        </div>
        <Button variant="primary" className="w-full" onClick={() => session.setMode('overview')}>
          Choose software
        </Button>
      </section>
    )
  }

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
  const program = deviceHome.program
  const updating = showUpdates && (softwareUpdateActive(softwareUpdate) || softwareUpdate.UpdaterState === 'checking...')
  const title = program?.name ?? softwareName(software) ?? 'Software'
  const versionText = showUpdates && softwareVersion ? `${softwareVersion}${softwareCommit ? ` · ${softwareCommit}` : ''}` : program?.version || ''
  const subtitle = software && !program ? (versionText ? `Not running · ${versionText}` : 'Not running') : versionText || (program ? 'Running' : 'Not reported')
  const activeBranch = softwareTargetBranch || softwareCurrentBranch || software?.branch || ''
  const branchOptions = (availableBranches.length ? availableBranches : activeBranch ? [activeBranch] : []).map((branch) => ({ value: branch, label: branch }))
  const badge = !showUpdates
    ? null
    : {
        tone: softwareFailure ? 'is-error' : softwareUpdateAvailable ? 'is-info' : softwareWaitingForInternet ? '' : softwareDownloadAvailable ? 'is-warning' : 'is-ok',
        label: updating
          ? String(softwareUpdate.UpdaterState).replaceAll('.', '')
          : softwareFailure
            ? 'Update failed'
            : softwareUpdateAvailable
              ? 'Ready'
              : softwareWaitingForInternet
                ? 'Waiting for internet'
                : softwareDownloadAvailable
                  ? 'Available'
                  : 'Up to date',
      }
  const repoShort = softwareName(software)

  return (
    <>
      {showUpdates ? <SoftwareErrorNotice error={softwareFailure} /> : null}
      <section className="app-card" aria-label="Installed software">
        <div className="flex items-center gap-3">
          {icon(Package)}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{title}</div>
            <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">{subtitle}</div>
          </div>
          {badge ? <span className={`app-badge ${badge.tone}`}>{badge.label}</span> : null}
        </div>

        {showUpdates && updateProgress !== undefined ? (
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

        {showUpdates && branchOptions.length ? (
          <div className="grid gap-1.5">
            <label className="text-xs font-medium text-[var(--sheet-muted)]">Branch</label>
            <Select
              ariaLabel="Branch"
              value={activeBranch}
              onChange={(branch) => {
                if (branch !== softwareTargetBranch) void softwareAction('branch', 'setUpdateBranch', { branch })
              }}
              disabled={updatesDisabled || !!softwareBusy || updating}
              options={branchOptions}
            />
          </div>
        ) : null}

        {software || showUpdates ? (
          <dl className="grid gap-2 rounded-xl bg-[var(--sheet-raised)] px-3.5 py-3 text-sm [&>div]:flex [&>div]:items-start [&>div]:justify-between [&>div]:gap-4 [&_dt]:text-[var(--sheet-muted)] [&_dd]:min-w-0 [&_dd]:text-right">
            {software ? (
              <div>
                <dt>Repository</dt>
                <dd className="grid">
                  <span className="font-medium">{repoShort}</span>
                  {software.url !== `https://github.com/${repoShort}` ? <small className="break-all text-[var(--sheet-muted)]">{software.url}</small> : null}
                </dd>
              </div>
            ) : null}
            {software && (!showUpdates || !branchOptions.length) ? (
              <div>
                <dt>Branch</dt>
                <dd className="flex items-center gap-1.5 font-medium">
                  <GitBranch size={14} aria-hidden="true" />
                  {software.branch || 'Default branch'}
                </dd>
              </div>
            ) : null}
            {software?.installedAt ? (
              <div>
                <dt>Installed</dt>
                <dd>{displayMinute(software.installedAt)}</dd>
              </div>
            ) : null}
            {showUpdates ? (
              <div>
                <dt>Last checked</dt>
                <dd>{displayMinute(softwareUpdate.UpdaterLastFetchTime ?? softwareUpdate.LastUpdateTime)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {showUpdates && softwareReleaseNotes.length ? (
          <div className="border-t border-[var(--sheet-border)] pt-3">
            {softwareReleaseNotes.map((block, index) =>
              block.kind === 'h1' ? (
                <h3 key={index} className="mb-2 mt-4 text-base font-semibold text-[var(--sheet-text)] first:mt-0">
                  {block.text}
                </h3>
              ) : block.kind === 'h2' ? (
                <h4 key={index} className="mb-1.5 mt-3 text-sm font-semibold text-[var(--sheet-text)]">
                  {block.text}
                </h4>
              ) : block.kind === 'h3' ? (
                <h5 key={index} className="mb-1 mt-2.5 text-sm font-semibold text-[var(--sheet-label)]">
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
        ) : null}

        {showUpdates ? (
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => void softwareAction('check', 'checkSoftwareUpdate')} disabled={updatesDisabled || !!softwareBusy || updating}>
              <RefreshCw size={16} className={softwareBusy === 'check' ? 'animate-spin' : ''} /> {softwareBusy === 'check' ? 'Checking…' : 'Check'}
            </Button>
            {softwareUpdateAvailable ? (
              <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('install', 'installSoftwareUpdate')} disabled={updatesDisabled || !!softwareBusy || updating}>
                <Package size={16} /> Install & restart
              </Button>
            ) : softwareDownloadAvailable ? (
              <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('download', 'downloadSoftwareUpdate')} disabled={updatesDisabled || !!softwareBusy || updating}>
                <Download size={16} /> {softwareBusy === 'download' ? 'Starting…' : 'Download'}
              </Button>
            ) : null}
          </div>
        ) : null}

        {software ? (
          <Button variant="danger" className="w-full" onClick={() => void uninstall()} disabled={busyRestricted || !!uninstallState}>
            {uninstallState ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
            {uninstallState || 'Uninstall'}
          </Button>
        ) : null}
        {uninstallError ? (
          <p className="app-notice is-error" role="alert">
            {uninstallError}
          </p>
        ) : null}
      </section>
    </>
  )
}

/** VamOS version, system update, and factory reset. */
function SystemUpdate({ session }: { session: Session }) {
  const { deviceHome, busyRestricted, deviceControlsDisabled } = session
  const osUpdate = deviceHome.osUpdate ?? undefined
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [resetState, setResetState] = useState('')
  const [resetError, setResetError] = useState('')
  const progress = typeof osUpdate?.progress === 'number' && ['writing', 'verified', 'ready'].includes(osUpdate.state ?? '') ? Math.round(osUpdate.progress) : undefined
  const [found, setFound] = useState(false)
  const installable = found || osUpdate?.state === 'verified'
  async function run(action: 'check' | 'install') {
    setBusy(action)
    setError('')
    setResult('')
    try {
      if (action === 'check') {
        const { available } = (await session.callMethod('checkOsUpdate')) as DeviceMethodResult<'checkOsUpdate'>
        setFound(!!available)
        setResult(available ? `VamOS ${available.version} is available.` : 'VamOS is up to date.')
      } else {
        await session.callMethod('installOsUpdate')
        setFound(false)
      }
    } catch (failure) {
      setError(methodUnavailable(failure) ? 'This device cannot update VamOS from the app.' : deviceErrorMessage(failure))
    } finally {
      setBusy('')
    }
  }
  async function factoryReset() {
    const device = session.to
    if (!window.confirm('Factory reset this device? This erases installed software, local recordings, settings, saved networks and SSH keys. All apps lose device access. Pair again after it restarts.')) return
    setResetState('Resetting…')
    setResetError('')
    try {
      await session.callMethod('factoryReset')
      setResetState('Reset requested. Pair again after the device restarts.')
    } catch (failure) {
      setResetState('')
      setResetError(deviceErrorMessage(failure))
      return
    }
    try {
      await session.forgetDevice(device)
    } catch {
      setResetError('The reset was requested. Remove the saved device from this app before pairing again.')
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
      {result ? (
        <p role="status" className="text-sm text-[var(--sheet-muted)]">
          {result}
        </p>
      ) : null}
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
      <Button variant="danger" className="w-full" onClick={() => void factoryReset()} disabled={busyRestricted || !!resetState}>
        {resetState || 'Factory reset'}
      </Button>
      {resetState ? (
        <p role="status" className="text-sm text-[var(--sheet-muted)]">
          {resetState}
        </p>
      ) : null}
      {resetError ? (
        <p className="app-notice is-error" role="alert">
          {resetError}
        </p>
      ) : null}
    </section>
  )
}

export function SoftwareSettings({ session }: { session: Session }) {
  const { deviceBusy } = session
  return (
    <section className="device-settings-section" aria-label="Software settings">
      <div className="settings-page">
        {deviceBusy ? <p className="settings-hint">{busyMessage(deviceBusy)}</p> : null}
        <ProgramCard session={session} />
        <SystemUpdate session={session} />
      </div>
    </section>
  )
}
