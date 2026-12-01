import { ChevronRight, SquareTerminal, SlidersHorizontal, FileCode2 } from 'lucide-react'
import { type ReactNode } from 'react'
import { GithubSshKeys } from './github-ssh-keys.tsx'
import { PublicKeyField } from './public-key-field.tsx'
import { Button, ToggleRow } from './ui.tsx'
import { asBool, developerSettings } from './settings-format.tsx'
import type { AppSession } from './use-app-session.ts'

export function DeveloperSettings({
  session,
  resetOnboarding,
}: {
  session: Pick<AppSession, 'client' | 'deviceControlsDisabled' | 'ignitionOff' | 'ignitionRestricted' | 'liveState' | 'params' | 'selectedPeer' | 'setMode' | 'settings'>
  resetOnboarding: ReactNode
}) {
  const { client, deviceControlsDisabled, ignitionOff, ignitionRestricted, liveState, params, selectedPeer, setMode, settings } = session
  const { saveParams } = settings
  return (
    <div className="grid min-w-0 grid-cols-1 gap-7">
      {selectedPeer?.publicKey ? <PublicKeyField key={selectedPeer.publicKey} publicKey={selectedPeer.publicKey} owner="device" /> : null}
      <div className="device-section-links">
        <Button onClick={() => setMode('params')}>
          <span className="section-link-icon">
            <SlidersHorizontal size={20} />
          </span>
          <span>
            <strong>Parameters</strong>
            <small>Search and edit fork parameters</small>
          </span>
          <ChevronRight size={17} />
        </Button>
        <Button onClick={() => setMode('ssh')}>
          <span className="section-link-icon">
            <SquareTerminal size={20} />
          </span>
          <span>
            <strong>Terminal</strong>
          </span>
          <ChevronRight size={17} />
        </Button>
        <Button onClick={() => setMode('cabana')}>
          <span className="section-link-icon">
            <FileCode2 size={20} />
          </span>
          <span>
            <strong>Cabana</strong>
            <small>Inspect live CAN messages</small>
          </span>
          <ChevronRight size={17} />
        </Button>
      </div>
      <section>
        <GithubSshKeys client={client} ignitionOff={ignitionOff} disabled={deviceControlsDisabled} devicePublicKey={selectedPeer?.publicKey} />
        <div className="overflow-hidden">
          {developerSettings.map(([key, label]) => {
            const deviceType = liveState?.services?.deviceState?.deviceType ?? selectedPeer?.deviceType
            if (key === 'AdbEnabled' && !['tici', 'tizi', 'mici'].includes(deviceType ?? '')) return null
            if (key === 'PhysicalPasswordLogin' && deviceType !== 'v0') return null
            const enabled = asBool(params[key] ?? (key === 'PhysicalPasswordLogin'))
            return <ToggleRow key={key} className="px-1" label={label} checked={enabled} disabled={ignitionRestricted} onChange={(checked) => void saveParams({ [key]: checked })} />
          })}
        </div>
      </section>
      {resetOnboarding}
    </div>
  )
}
