import { useEffect, useState } from 'react'
import { getAsiusSharing, setAsiusSharing } from './asius-sharing.ts'
import { deviceErrorMessage } from './device-errors.ts'
import { DrivingPersonality } from './driving-personality.tsx'
import { SaveField, SettingsField } from './settings-fields.tsx'
import { Power, RefreshCw, RotateCcw } from 'lucide-react'
import { Button, Select, ToggleRow } from './ui.tsx'
import { asBool, generalSettings, initialCruiseSpeedOptions, SHARE_DATA_DESCRIPTION } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'
import { CalibrationDetails } from './calibration-details.tsx'

/** "Share data with Asius" adds or removes the Asius sharing key as an app with the storage role. */
function AsiusSharingToggle({ callMethod, disabled }: { callMethod: AppSession['callMethod']; disabled: boolean }) {
  const [checked, setChecked] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (disabled) return
    let current = true
    getAsiusSharing(callMethod)
      .then((value) => current && setChecked(value))
      .catch((failure) => current && setError(deviceErrorMessage(failure)))
    return () => {
      current = false
    }
  }, [callMethod, disabled])
  const change = async (enabled: boolean) => {
    setBusy(true)
    setError('')
    try {
      await setAsiusSharing(callMethod, enabled)
      setChecked(enabled)
    } catch (failure) {
      setError(deviceErrorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <ToggleRow
      label="Share data with Asius"
      description={error || SHARE_DATA_DESCRIPTION}
      checked={!!checked}
      disabled={disabled || busy || checked === undefined}
      onChange={(enabled) => void change(enabled)}
    />
  )
}

export function ControlsSettings({ session }: { session: Pick<AppSession, 'callMethod' | 'to' | 'deviceControlsDisabled' | 'deviceDataFresh' | 'busyRestricted' | 'features' | 'liveState' | 'params' | 'settings'> }) {
  const { deviceControlsDisabled, deviceDataFresh, busyRestricted, features, liveState, params, settings } = session
  const { deviceName, saveDeviceName, saveParams } = settings
  const programDisabled = deviceControlsDisabled || !features.programSettings
  const programBusyDisabled = busyRestricted || !features.programSettings
  if (!features.show.programSettings)
    return (
      <div className="settings-page">
        <SaveField key={session.to} label="Device name" id="device-name" value={deviceName} maxLength={40} disabled={deviceControlsDisabled} onSave={saveDeviceName} />
      </div>
    )
  return (
    <div className="settings-page">
      <SettingsField label="Driving personality">
        <DrivingPersonality
          value={Number(params.LongitudinalPersonality)}
          disabled={programDisabled}
          onChange={(value) => void saveParams({ LongitudinalPersonality: value })}
        />
      </SettingsField>

      <SaveField key={session.to} label="Device name" id="device-name" value={deviceName} maxLength={40} disabled={deviceControlsDisabled} onSave={saveDeviceName} />

      <section className="app-list">
        {generalSettings.map(([key, label]) => {
          if ((key === 'VoiceAlertsEnabled' || key === 'AlwaysOnDM') && params[key] === undefined) return null
          const enabled = asBool(params[key])
          return <ToggleRow key={key} label={label} checked={enabled} disabled={programDisabled} onChange={(checked) => void saveParams({ [key]: checked })} />
        })}
        <AsiusSharingToggle callMethod={session.callMethod} disabled={deviceControlsDisabled} />
      </section>

      {params.InitialCruiseSpeedKph === undefined ? null : (
        <SettingsField label="Initial max speed">
          <Select
            ariaLabel="Initial max speed"
            value={initialCruiseSpeedOptions(asBool(params.IsMetric), Number(params.InitialCruiseSpeedKph)).value}
            disabled={programDisabled}
            onChange={(value) => void saveParams({ InitialCruiseSpeedKph: value })}
            options={initialCruiseSpeedOptions(asBool(params.IsMetric), Number(params.InitialCruiseSpeedKph)).options}
          />
        </SettingsField>
      )}

      <CalibrationDetails
        data={liveState?.services?.extrinsicsCalibration}
        savedData={liveState?.savedCalibration}
        connected={!deviceControlsDisabled}
        fresh={deviceDataFresh}
        receivedAt={liveState?.receivedAt}
        action={
          <Button
            variant="secondary"
            className="w-full"
            onClick={() =>
              void saveParams({
                CalibrationParams: null,
                LiveTorqueParameters: null,
                LiveParametersV2: null,
                LiveDelay: null,
                OnroadCycleRequested: true,
              })
            }
            disabled={programDisabled}
          >
            <RotateCcw size={18} />
            Reset calibration
          </Button>
        }
      />

      <section className="settings-footer" aria-label="Device power">
        <div className="flex gap-3">
          <Button variant="secondary" className="flex-1 sm:min-w-40 sm:flex-none" onClick={() => void saveParams({ DoReboot: true })} disabled={programBusyDisabled}>
            <RefreshCw size={18} />
            Reboot
          </Button>
          <Button variant="danger" className="flex-1 sm:min-w-40 sm:flex-none" onClick={() => void saveParams({ DoShutdown: true })} disabled={programBusyDisabled}>
            <Power size={18} />
            Power off
          </Button>
        </div>
      </section>
    </div>
  )
}
