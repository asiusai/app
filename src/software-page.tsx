import { useState } from 'react'
import { deviceModelName } from './core/device-model.ts'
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
    branchInput,
    setBranchInput,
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
      {!ignitionOff ? <p className="text-xs text-zinc-500">Turn ignition off to check, download or install software.</p> : null}
      <SoftwareErrorNotice error={softwareFailure} />
      <div className="grid gap-7">
        <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.045] p-4 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-zinc-800 text-blue-400">
              <Package size={21} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{softwareVersion}</div>
              <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-zinc-500">
                <GitBranch size={13} /> {softwareCurrentBranch}
                {softwareCommit ? ` · ${softwareCommit}` : ''}
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${softwareFailure ? 'bg-red-500/10 text-red-400' : softwareUpdateAvailable ? 'bg-blue-500/15 text-blue-400' : softwareWaitingForInternet ? 'bg-zinc-500/10 text-zinc-400' : softwareDownloadAvailable ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/10 text-emerald-400'}`}
            >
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
            <div className="mt-5">
              <div className="mb-2 flex justify-between text-xs text-zinc-400">
                <span>Updating software</span>
                <span>{updateProgress}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                <div className="h-full rounded-full bg-blue-500 transition-[width]" style={{ width: `${updateProgress}%` }} />
              </div>
            </div>
          ) : null}

          <div className="mt-5 flex gap-2">
            <Button
              className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-white/[0.1] bg-white/[0.025] px-3 text-sm font-medium text-zinc-300 active:bg-white/[0.07]"
              onClick={() => void softwareAction('check', 'checkSoftwareUpdate')}
              disabled={ignitionRestricted || !!softwareBusy || updating}
            >
              <RefreshCw size={16} className={softwareBusy === 'check' ? 'animate-spin' : ''} /> {softwareBusy === 'check' ? 'Checking…' : 'Check'}
            </Button>
            {softwareUpdateAvailable ? (
              <Button
                className="flex min-h-11 flex-[1.5] items-center justify-center gap-2 rounded-xl bg-blue-500 px-3 text-sm font-medium text-white active:bg-blue-400 disabled:opacity-40"
                onClick={() => void softwareAction('install', 'installSoftwareUpdate')}
                disabled={ignitionRestricted || !!softwareBusy || updating}
              >
                <Package size={16} /> Install & restart
              </Button>
            ) : softwareDownloadAvailable ? (
              <Button
                className="flex min-h-11 flex-[1.5] items-center justify-center gap-2 rounded-xl bg-blue-500 px-3 text-sm font-medium text-white active:bg-blue-400 disabled:opacity-40"
                onClick={() => void softwareAction('download', 'downloadSoftwareUpdate')}
                disabled={ignitionRestricted || !!softwareBusy || updating}
              >
                <Download size={16} /> {softwareBusy === 'download' ? 'Starting…' : 'Download'}
              </Button>
            ) : null}
          </div>

          <div className="mt-4 border-t border-white/[0.07] pt-3 text-xs text-zinc-500">Last checked: {displayMinute(software.UpdaterLastFetchTime ?? software.LastUpdateTime)}</div>
        </section>

        <section>
          <h2 className="px-1 text-sm font-medium text-zinc-400">Update branch</h2>
          <div className="mt-2 flex gap-2">
            <Select
              ariaLabel="Update branch"
              className="min-w-0 flex-1"
              value={branchInput || softwareTargetBranch}
              onChange={setBranchInput}
              disabled={ignitionRestricted || !!softwareBusy || updating}
              options={(availableBranches.length ? availableBranches : [softwareTargetBranch]).map((branch) => ({ value: branch, label: branch }))}
            />
            <Button
              variant="secondary"
              className="h-12 shrink-0 text-blue-400"
              onClick={() => void softwareAction('branch', 'setUpdateBranch', { branch: branchInput || softwareTargetBranch })}
              disabled={ignitionRestricted || !!softwareBusy || updating || (branchInput || softwareTargetBranch) === softwareTargetBranch}
            >
              Apply
            </Button>
          </div>
        </section>

        <section>
          <Button
            variant="secondary"
            className="h-12 w-full text-red-400"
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
                  <h3 key={index} className="mb-2 mt-5 text-lg font-semibold text-zinc-100 first:mt-0">
                    {block.text}
                  </h3>
                ) : block.kind === 'h2' ? (
                  <h4 key={index} className="mb-1.5 mt-4 text-base font-semibold text-zinc-200">
                    {block.text}
                  </h4>
                ) : block.kind === 'h3' ? (
                  <h5 key={index} className="mb-1 mt-3 text-sm font-semibold text-zinc-300">
                    {block.text}
                  </h5>
                ) : block.kind === 'li' ? (
                  <div key={index} className="flex gap-2 py-0.5 text-sm leading-5 text-zinc-500">
                    <span className="text-zinc-700">•</span>
                    <span>{block.text}</span>
                  </div>
                ) : (
                  <p key={index} className="mb-2 text-sm leading-5 text-zinc-500">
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
