import { useState } from 'react'
import { softwareUpdateActive, softwareUpdateChecked } from './device-status.ts'
import { Download, GitBranch, HardDrive, LoaderCircle, Package, RefreshCw, Trash2 } from 'lucide-react'
import { SoftwareErrorNotice } from './software-error.tsx'
import { Button, Select } from './ui.tsx'
import { displayMinute, latestTime } from './settings-format.tsx'
import { softwareName } from './device-home.tsx'
import { busyMessage, deviceErrorMessage } from './device-errors.ts'
import type { AppSession } from './use-app-session.ts'

type Session = Pick<AppSession, 'busyRestricted' | 'deviceBusy' | 'deviceControlsDisabled' | 'deviceHome' | 'features' | 'settings' | 'callMethod' | 'forgetDevice' | 'refreshCapabilities' | 'setMode' | 'to'>

const icon = (Icon: typeof Package) => (
  <span className="app-row-icon grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--sheet-raised)]">
    <Icon size={21} />
  </span>
)

/** One card for the installed program: identity, update status and actions, branch, details, and uninstall. */
function ProgramCard({ session }: { session: Session }) {
  const { deviceHome, busyRestricted, features, settings } = session
  const stack = deviceHome.stack
  const showUpdates = features.show.updates
  const updatesDisabled = busyRestricted || !features.updates
  const [uninstallState, setUninstallState] = useState('')
  const [uninstallError, setUninstallError] = useState('')
  const [restarting, setRestarting] = useState(false)
  async function uninstall() {
    if (!window.confirm('Uninstall the software from this device? The device stops the program and deletes its files. Settings, Wi-Fi and paired apps stay.')) return
    setUninstallState('Uninstalling…')
    setUninstallError('')
    try {
      await session.callMethod('uninstallStack')
      await session.refreshCapabilities()
    } catch (failure) {
      setUninstallError(deviceErrorMessage(failure))
    } finally {
      setUninstallState('')
    }
  }

  if (stack === undefined && !showUpdates) return null

  if (stack === null) {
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
    softwareNotice,
    softwareReleaseNotes,
    softwareTargetBranch,
    softwareUpdateAvailable,
    softwareVersion,
    softwareWaitingForInternet,
    updateProgress,
  } = settings
  const running = !!stack?.name
  const checking = showUpdates && String(softwareUpdate.UpdaterState ?? '').toLowerCase().includes('checking')
  const updating = showUpdates && (softwareUpdateActive(softwareUpdate) || checking)
  const title = stack?.name ?? softwareName(stack) ?? 'Software'
  const versionText = showUpdates && softwareVersion ? `${softwareVersion}${softwareCommit ? ` · ${softwareCommit}` : ''}` : stack?.version || ''
  const subtitle = !deviceHome.connected ? (restarting ? 'Restarting…' : 'Offline') : stack && !running ? (versionText ? `Not running · ${versionText}` : 'Not running') : versionText || (running ? 'Running' : 'Not reported')
  const activeBranch = softwareTargetBranch || softwareCurrentBranch || stack?.branch || ''
  const branchOptions = (availableBranches.length ? availableBranches : activeBranch ? [activeBranch] : []).map((branch) => ({ value: branch, label: branch }))
  const badge = !showUpdates
    ? null
    : {
        tone: softwareFailure ? 'is-error' : softwareUpdateAvailable ? 'is-info' : softwareWaitingForInternet ? '' : softwareDownloadAvailable ? 'is-warning' : softwareUpdateChecked(softwareUpdate) ? 'is-ok' : '',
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
                  : softwareUpdateChecked(softwareUpdate)
                    ? 'Up to date'
                    : 'Not checked',
      }
  const repoShort = softwareName(stack)

  return (
    <>
      {showUpdates ? <SoftwareErrorNotice error={softwareNotice} /> : null}
      <section className="app-card" aria-label="Installed software">
        <div className="flex items-center gap-3">
          {icon(Package)}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{title}</div>
            <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">{subtitle}</div>
          </div>
          {badge ? <span className={`app-badge ${badge.tone}`}>{badge.label}</span> : null}
        </div>

        {showUpdates && (updating || updateProgress !== undefined) ? (
          <div>
            <div className="mb-2 flex justify-between text-xs text-[var(--sheet-muted)]">
              <span>{checking ? 'Checking for updates' : 'Updating software'}</span>
              {updateProgress !== undefined ? <span>{updateProgress}%</span> : null}
            </div>
            <div
              className="h-1.5 overflow-hidden rounded-full bg-[var(--sheet-raised)]"
              role="progressbar"
              aria-label="Software update progress"
              {...(updateProgress !== undefined ? { 'aria-valuenow': updateProgress, 'aria-valuemin': 0, 'aria-valuemax': 100 } : {})}
            >
              {updateProgress !== undefined ? (
                <div className="h-full rounded-full bg-[var(--sheet-green)] transition-[width]" style={{ width: `${updateProgress}%` }} />
              ) : (
                <div className="app-progress-indeterminate h-full rounded-full bg-[var(--sheet-green)]" />
              )}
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

        {stack || showUpdates ? (
          <dl className="grid gap-2 rounded-xl bg-[var(--sheet-raised)] px-3.5 py-3 text-sm [&>div]:flex [&>div]:items-start [&>div]:justify-between [&>div]:gap-4 [&_dt]:text-[var(--sheet-muted)] [&_dd]:min-w-0 [&_dd]:text-right">
            {stack ? (
              <div>
                <dt>Repository</dt>
                <dd className="grid">
                  <span className="font-medium">{repoShort}</span>
                  {stack.url !== `https://github.com/${repoShort}` ? <small className="break-all text-[var(--sheet-muted)]">{stack.url}</small> : null}
                </dd>
              </div>
            ) : null}
            {stack && (!showUpdates || !branchOptions.length) ? (
              <div>
                <dt>Branch</dt>
                <dd className="flex items-center gap-1.5 font-medium">
                  <GitBranch size={14} aria-hidden="true" />
                  {stack.branch || 'Default branch'}
                </dd>
              </div>
            ) : null}
            {stack?.installedAt ? (
              <div>
                <dt>Installed</dt>
                <dd>{displayMinute(stack.installedAt)}</dd>
              </div>
            ) : null}
            {showUpdates ? (
              <div>
                <dt>Last checked</dt>
                <dd>{displayMinute(latestTime(softwareUpdate.UpdaterLastFetchTime, softwareUpdate.LastUpdateTime))}</dd>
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
              <Button
                variant="primary"
                className="flex-[1.5]"
                onClick={() => {
                  setRestarting(true)
                  void softwareAction('install', 'installSoftwareUpdate')
                }}
                disabled={updatesDisabled || !!softwareBusy || updating || restarting}
              >
                {softwareBusy === 'install' || restarting ? <LoaderCircle size={16} className="animate-spin" /> : <Package size={16} />}
                {softwareBusy === 'install' || restarting ? 'Restarting…' : 'Install & restart'}
              </Button>
            ) : softwareDownloadAvailable ? (
              <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('download', 'downloadSoftwareUpdate')} disabled={updatesDisabled || !!softwareBusy || updating}>
                <Download size={16} /> {softwareBusy === 'download' ? 'Starting…' : 'Download'}
              </Button>
            ) : null}
          </div>
        ) : null}

        {stack ? (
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

/** Plain text for a VamOS update. A committed update is the running system, so it gets no line. */
export const osUpdateText = (update: { state?: string | null; version?: string | null }) => {
  const name = `VamOS ${update.version ?? 'update'}`
  switch (update.state) {
    case 'writing':
      return `Installing ${name}…`
    case 'verified':
      return `${name} is installed but not active yet.`
    case 'ready':
      return `${name} starts at the next restart.`
    case 'failed':
      return `${name} failed to install.`
    default:
      return undefined
  }
}

/** VamOS version, update status, and factory reset. */
function SystemUpdate({ session }: { session: Session }) {
  const { deviceHome, busyRestricted } = session
  const osUpdate = deviceHome.osUpdate ?? undefined
  const updateText = osUpdate ? osUpdateText(osUpdate) : undefined
  const [resetState, setResetState] = useState('')
  const [resetError, setResetError] = useState('')
  const rawProgress = typeof osUpdate?.progress === 'number' && ['writing', 'verified', 'ready'].includes(osUpdate.state ?? '') ? Math.round(osUpdate.progress) : undefined
  const progress = rawProgress !== undefined && rawProgress > 0 ? rawProgress : undefined
  const writing = osUpdate?.state === 'writing'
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
          <div className="mt-0.5 truncate text-sm text-[var(--sheet-muted)]">{updateText ?? 'Installed operating system'}</div>
        </div>
      </div>
      {(progress !== undefined && progress < 100) || writing ? (
        <div
          className="h-1.5 overflow-hidden rounded-full bg-[var(--sheet-raised)]"
          role="progressbar"
          aria-label="VamOS update progress"
          {...(progress !== undefined ? { 'aria-valuenow': progress, 'aria-valuemin': 0, 'aria-valuemax': 100 } : {})}
        >
          {progress !== undefined ? (
            <div className="h-full rounded-full bg-[var(--sheet-green)] transition-[width]" style={{ width: `${progress}%` }} />
          ) : (
            <div className="app-progress-indeterminate h-full rounded-full bg-[var(--sheet-green)]" />
          )}
        </div>
      ) : null}
      {osUpdate?.state === 'failed' && osUpdate.error ? (
        <p className="app-notice is-error" role="alert">
          {osUpdate.error}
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
