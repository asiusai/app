import { type ReactNode } from 'react'
import { GithubSshKeys } from './github-ssh-keys.tsx'
import { PublicKeyField } from './public-key-field.tsx'
import { ToggleRow } from './ui.tsx'
import { asBool, developerSettings } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'

export function DeveloperSettings({
  session,
  resetOnboarding,
}: {
  session: Pick<AppSession, 'client' | 'deviceControlsDisabled' | 'ignitionOff' | 'ignitionRestricted' | 'liveState' | 'params' | 'selectedPeer' | 'settings'>
  resetOnboarding: ReactNode
}) {
  const { client, deviceControlsDisabled, ignitionOff, ignitionRestricted, liveState, params, selectedPeer, settings } = session
  const { saveParams } = settings
  return (
    <div className="settings-page">
      {selectedPeer?.publicKey ? <PublicKeyField key={selectedPeer.publicKey} publicKey={selectedPeer.publicKey} owner="device" /> : null}
      <section className="grid gap-[var(--group-gap,12px)]">
        <GithubSshKeys key={selectedPeer?.publicKey} client={client} ignitionOff={ignitionOff} disabled={deviceControlsDisabled} devicePublicKey={selectedPeer?.publicKey} />
        <div className="app-list">
          {developerSettings.map(([key, label]) => {
            const deviceType = liveState?.services?.deviceState?.deviceType ?? selectedPeer?.deviceType
            if (key === 'AdbEnabled' && !['tici', 'tizi', 'mici'].includes(deviceType ?? '')) return null
            if (key === 'PhysicalPasswordLogin' && deviceType !== 'v0') return null
            const enabled = asBool(params[key] ?? key === 'PhysicalPasswordLogin')
            return <ToggleRow key={key} label={label} checked={enabled} disabled={ignitionRestricted} onChange={(checked) => void saveParams({ [key]: checked })} />
          })}
        </div>
      </section>
      {resetOnboarding}
    </div>
  )
}
