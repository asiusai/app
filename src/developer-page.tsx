import { type ReactNode } from 'react'
import { GithubSshKeys } from './github-ssh-keys.tsx'
import { PublicKeyField } from './public-key-field.tsx'
import { ToggleRow } from './ui.tsx'
import { asBool, developerSettings, systemDeveloperSettings } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'

const SYSTEM_DEV_DESCRIPTIONS: Record<string, string> = {
  SshEnabled: 'Allow SSH login over USB, Wi-Fi, and relay using your SSH keys.',
  PhysicalPasswordLogin: 'Allow default password login over USB and serial console.',
}

export function DeveloperSettings({
  session,
  onboardingReset,
}: {
  session: Pick<AppSession, 'client' | 'deviceControlsDisabled' | 'deviceBusy' | 'busyRestricted' | 'features' | 'params' | 'selectedPeer' | 'settings'>
  onboardingReset: ReactNode
}) {
  const { client, deviceControlsDisabled, deviceBusy, busyRestricted, features, params, selectedPeer, settings } = session
  const { saveParams, saveSettings, shownSettings } = settings
  return (
    <div className="settings-page">
      {selectedPeer?.publicKey ? <PublicKeyField key={selectedPeer.publicKey} publicKey={selectedPeer.publicKey} owner="device" /> : null}
      <section className="grid gap-[var(--group-gap,12px)]">
        <GithubSshKeys key={selectedPeer?.publicKey} client={client} busy={deviceBusy} disabled={deviceControlsDisabled} devicePublicKey={selectedPeer?.publicKey} />
        <div className="app-list">
          {systemDeveloperSettings.map(([key, label]) => (
            <ToggleRow key={key} label={label} description={SYSTEM_DEV_DESCRIPTIONS[key]} checked={asBool(shownSettings[key] ?? key === 'PhysicalPasswordLogin')} disabled={busyRestricted} onChange={(checked) => void saveSettings({ [key]: checked })} />
          ))}
          {features.show.programSettings
            ? developerSettings.map(([key, label]) => <ToggleRow key={key} label={label} checked={asBool(params[key])} disabled={deviceControlsDisabled || !features.programSettings} onChange={(checked) => void saveParams({ [key]: checked })} />)
            : null}
        </div>
      </section>
      {onboardingReset}
    </div>
  )
}
