import { Power, RefreshCw, RotateCcw } from 'lucide-react'
import { Button, SegmentedControl, Select, ToggleRow } from './ui.tsx'
import { asBool, generalSettings, initialCruiseSpeedOptions } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'
import { CalibrationDetails } from './calibration-details.tsx'
import { SoundVolume } from './sound-volume.tsx'

export function ControlsSettings({ session }: { session: Pick<AppSession, 'to' | 'deviceControlsDisabled' | 'deviceDataFresh' | 'liveState' | 'params' | 'settings'> }) {
  const { deviceControlsDisabled, deviceDataFresh, liveState, params, settings } = session
  const { deviceNameBusy, deviceNameError, deviceNameInput, saveDeviceName, saveParams, setDeviceNameEditing, setDeviceNameInput } = settings
  return (
    <div className="grid gap-6">
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void saveDeviceName()
        }}
      >
        <label className="px-1 text-[0.95rem] font-medium" htmlFor="device-name">
          Device name
        </label>
        <div className="flex h-12 overflow-hidden rounded-xl border border-white/[0.08]">
          <input
            id="device-name"
            className="min-w-0 flex-1 bg-transparent px-3 text-sm outline-none disabled:text-zinc-600"
            value={deviceNameInput}
            maxLength={40}
            onFocus={() => setDeviceNameEditing(true)}
            onChange={(event) => setDeviceNameInput(event.target.value)}
            disabled={deviceControlsDisabled || deviceNameBusy}
          />
          <Button
            type="submit"
            className="border-l border-white/[0.08] px-4 text-sm font-medium text-blue-400 disabled:text-zinc-700"
            disabled={deviceControlsDisabled || deviceNameBusy || !deviceNameInput.trim() || deviceNameInput.trim() === liveState?.deviceName?.trim()}
          >
            {deviceNameBusy ? 'Saving…' : 'Save'}
          </Button>
        </div>
        {deviceNameError ? <p className="px-1 text-sm text-red-400">{deviceNameError}</p> : null}
        <p className="px-1 text-xs text-zinc-600">Reported by the device to every paired app.</p>
      </form>

      <section className="overflow-hidden">
        {generalSettings.map(([key, label]) => {
          if ((key === 'VoiceAlertsEnabled' || key === 'AlwaysOnDM') && params[key] === undefined) return null
          const enabled = asBool(params[key])
          return <ToggleRow key={key} label={label} checked={enabled} disabled={deviceControlsDisabled} onChange={(checked) => void saveParams({ [key]: checked })} />
        })}
        <ToggleRow
          label={
            <span className="flex flex-col items-start py-2 text-left">
              <span>Share driving data with Asius</span>
              <span className="mt-0.5 text-xs font-normal text-zinc-500">Allow Asius to read uploaded driving data to improve the driving stack.</span>
            </span>
          }
          checked={asBool(params.ShareDrivingData)}
          disabled={deviceControlsDisabled}
          onChange={(checked) => void saveParams({ ShareDrivingData: checked })}
        />
      </section>
      <SoundVolume key={session.to} value={params.SoundVolume} supported={'SoundVolume' in params}
        disabled={deviceControlsDisabled || !deviceDataFresh} save={settings.saveSoundVolume} />
      <div className="grid content-start gap-6">
        <section>
          <h2 className="px-1 text-[0.95rem] font-medium">Driving personality</h2>
          <SegmentedControl
            className="mt-2"
            value={Number(params.LongitudinalPersonality)}
            disabled={deviceControlsDisabled}
            onChange={(value) => void saveParams({ LongitudinalPersonality: value })}
            options={[
              { value: 2, label: 'Relaxed' },
              { value: 1, label: 'Standard' },
              { value: 0, label: 'Aggressive' },
            ]}
          />
        </section>
        {params.InitialCruiseSpeedKph === undefined ? null : (
          <section>
            <h2 className="px-1 text-[0.95rem] font-medium">Initial max speed</h2>
            <Select
              ariaLabel="Initial max speed"
              className="mt-2"
              value={initialCruiseSpeedOptions(asBool(params.IsMetric), Number(params.InitialCruiseSpeedKph)).value}
              disabled={deviceControlsDisabled}
              onChange={(value) => void saveParams({ InitialCruiseSpeedKph: value })}
              options={initialCruiseSpeedOptions(asBool(params.IsMetric), Number(params.InitialCruiseSpeedKph)).options}
            />
            <p className="mt-1 px-1 text-xs text-zinc-600">Used when openpilot controls the speed and the car does not set it.</p>
          </section>
        )}
      </div>
      <CalibrationDetails data={liveState?.services?.extrinsicsCalibration} savedData={liveState?.savedCalibration} connected={!deviceControlsDisabled} fresh={deviceDataFresh} receivedAt={liveState?.receivedAt} />
      <section>
        <div className="grid grid-cols-3 gap-3 px-4">
          <Button
            className="flex min-w-0 flex-col items-center gap-2 py-2 text-center text-xs font-medium text-zinc-300"
            onClick={() =>
              void saveParams({
                CalibrationParams: null,
                LiveTorqueParameters: null,
                LiveParametersV2: null,
                LiveDelay: null,
                OnroadCycleRequested: true,
              })
            }
            disabled={deviceControlsDisabled}
          >
            <span className="grid size-12 place-items-center rounded-2xl border border-white/10 bg-zinc-800/90 shadow-lg shadow-black/20 active:bg-zinc-700">
              <RotateCcw size={20} />
            </span>
            Reset calibration
          </Button>
          <Button className="flex min-w-0 flex-col items-center gap-2 py-2 text-center text-xs font-medium text-zinc-300" onClick={() => void saveParams({ DoReboot: true })} disabled={deviceControlsDisabled}>
            <span className="grid size-12 place-items-center rounded-2xl border border-white/10 bg-zinc-800/90 shadow-lg shadow-black/20 active:bg-zinc-700">
              <RefreshCw size={20} />
            </span>
            Reboot
          </Button>
          <Button className="flex min-w-0 flex-col items-center gap-2 py-2 text-center text-xs font-medium text-red-400" onClick={() => void saveParams({ DoShutdown: true })} disabled={deviceControlsDisabled}>
            <span className="grid size-12 place-items-center rounded-2xl border border-red-400/15 bg-red-500/10 shadow-lg shadow-black/20 active:bg-red-500/20">
              <Power size={20} />
            </span>
            Power off
          </Button>
        </div>
      </section>
    </div>
  )
}
