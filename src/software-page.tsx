import { useState } from 'react'
import { deviceModelName } from './core/device-model.ts'
import { SettingsField } from './settings-fields.tsx'
import { softwareUpdateActive } from './device-status.ts'
import { Download, GitBranch, Package, RefreshCw } from 'lucide-react'
import { SoftwareErrorNotice } from './software-error.tsx'
import { Button, Select } from './ui.tsx'
import { displayMinute } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'

export function SoftwareSettings({ session }: { session: Pick<AppSession, 'ignitionOff' | 'ignitionRestricted' | 'settings' | 'liveState' | 'selectedPeer' | 'callMethod' | 'forgetDevice' | 'to'> }) {
  const { ignitionOff, ignitionRestricted, settings } = session
  const deviceType = session.liveState?.services?.deviceState?.deviceType ?? session.selectedPeer?.deviceType
  const isAsius = deviceModelName(deviceType) === 'Asius v0' || deviceModelName(session.selectedPeer?.deviceType) === 'Asius v0'
  const [resetState, setResetState] = useState('')
  const [resetError, setResetError] = useState('')
  async function factoryReset() {
    const device = session.to
    if (!window.confirm('Factory reset this device? This erases local recordings, settings, saved networks, SSH keys and software changes. All apps lose device access. Pair again after it restarts.')) return
    setResetState('Preparing factory software…')
    setResetError('')
    try {
      const result = (await session.callMethod('factoryReset')) as { success: number; error?: string }
      if (result.success !== 1) throw new Error(result.error || 'The device rejected the reset.')
      setResetState('Reset requested. Pair again after the device restarts.')
    } catch (error) {
      setResetState('')
      const message = error instanceof Error ? error.message : String(error)
      setResetError(message.includes('method not found') ? 'Update openpilot on this device to use factory reset.' : message)
      return
    }
    try {
      await session.forgetDevice(device)
    } catch {
      setResetError('The reset was requested. Remove the saved device from this app before pairing again.')
    }
  }
  const {
    availableBranches,
    software,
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
  const updating = softwareUpdateActive(software) || software.UpdaterState === 'checking...'
  return (
    <section className="device-settings-section" aria-label="Software settings">
      <div className="settings-page">
        {!ignitionOff ? <p className="settings-hint">Turn ignition off to check, download or install software.</p> : null}
        <SoftwareErrorNotice error={softwareFailure} />
        <section className="app-card">
          <div className="flex items-center gap-3">
            <span className="app-row-icon grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--sheet-raised)]">
              <Package size={21} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{softwareVersion}</div>
              <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-[var(--sheet-muted)]">
                <GitBranch size={13} /> {softwareCurrentBranch}
                {softwareCommit ? ` · ${softwareCommit}` : ''}
              </div>
            </div>
            <span className={`app-badge ${softwareFailure ? 'is-error' : softwareUpdateAvailable ? 'is-info' : softwareWaitingForInternet ? '' : softwareDownloadAvailable ? 'is-warning' : 'is-ok'}`}>
              {updating
                ? String(software.UpdaterState).replaceAll('.', '')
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
            <Button variant="secondary" className="flex-1" onClick={() => void softwareAction('check', 'checkSoftwareUpdate')} disabled={ignitionRestricted || !!softwareBusy || updating}>
              <RefreshCw size={16} className={softwareBusy === 'check' ? 'animate-spin' : ''} /> {softwareBusy === 'check' ? 'Checking…' : 'Check'}
            </Button>
            {softwareUpdateAvailable ? (
              <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('install', 'installSoftwareUpdate')} disabled={ignitionRestricted || !!softwareBusy || updating}>
                <Package size={16} /> Install & restart
              </Button>
            ) : softwareDownloadAvailable ? (
              <Button variant="primary" className="flex-[1.5]" onClick={() => void softwareAction('download', 'downloadSoftwareUpdate')} disabled={ignitionRestricted || !!softwareBusy || updating}>
                <Download size={16} /> {softwareBusy === 'download' ? 'Starting…' : 'Download'}
              </Button>
            ) : null}
          </div>

          <div className="border-t border-[var(--sheet-border)] pt-3 text-xs text-[var(--sheet-muted)]">Last checked: {displayMinute(software.UpdaterLastFetchTime ?? software.LastUpdateTime)}</div>
        </section>

        <SettingsField label="Update branch">
          <Select
            ariaLabel="Update branch"
            value={softwareTargetBranch}
            onChange={(branch) => {
              if (branch !== softwareTargetBranch) void softwareAction('branch', 'setUpdateBranch', { branch })
            }}
            disabled={ignitionRestricted || !!softwareBusy || updating}
            options={(availableBranches.length ? availableBranches : [softwareTargetBranch]).map((branch) => ({ value: branch, label: branch }))}
          />
        </SettingsField>

        <section className="settings-footer">
          <Button
            variant="danger"
            className="w-full"
            onClick={() => {
              if (isAsius) void factoryReset()
              else if (window.confirm('Uninstall openpilot from this device? The device restarts and removes its software.')) void settings.saveParams({ DoUninstall: true })
            }}
            disabled={!deviceType || ignitionRestricted || !!softwareBusy || updating || !!resetState}
          >
            {isAsius ? 'Factory reset' : 'Uninstall'}
          </Button>
          {resetState && <p role="status">{resetState}</p>}
          {resetError && <p role="alert">{resetError}</p>}
        </section>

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
      </div>
    </section>
  )
}
