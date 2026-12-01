import { Monitor, Moon, RotateCcw, Sun } from 'lucide-react'
import { PublicKeyField } from './public-key-field.tsx'
import { ServerSettings } from './server-settings.tsx'
import { Button, SegmentedControl } from './ui.tsx'
import type { AppSession } from './use-app-session.ts'

export function AppSettingsPage({
  session,
}: {
  session: Pick<
    AppSession,
    | 'client'
    | 'distanceUnit'
    | 'identityResetBusy'
    | 'identityResetConfirming'
    | 'identityResetError'
    | 'resetAppIdentity'
    | 'setDistanceUnit'
    | 'setIdentityResetConfirming'
    | 'setIdentityResetError'
    | 'setThemePreference'
    | 'themePreference'
  >
}) {
  const { client, distanceUnit, identityResetBusy, identityResetConfirming, identityResetError, resetAppIdentity, setDistanceUnit, setIdentityResetConfirming, setIdentityResetError, setThemePreference, themePreference } = session
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-7">
      <PublicKeyField key={client.publicKey} publicKey={client.publicKey} owner="app" />
      <section>
        <h2 className="mb-3 px-1 text-sm font-medium text-zinc-500">Appearance</h2>
        <SegmentedControl
          value={themePreference}
          onChange={setThemePreference}
          options={[
            { value: 'system', label: 'System', icon: <Monitor size={17} /> },
            { value: 'light', label: 'Light', icon: <Sun size={17} /> },
            { value: 'dark', label: 'Dark', icon: <Moon size={17} /> },
          ]}
        />
        <p className="mt-2 px-1 text-xs leading-5 text-zinc-500">System follows this device’s appearance. Choose Light or Dark to override it.</p>
      </section>

      <section>
        <h2 className="mb-3 px-1 text-sm font-medium text-zinc-500">Distance units</h2>
        <SegmentedControl
          value={distanceUnit}
          onChange={setDistanceUnit}
          options={[
            { value: 'km', label: 'Kilometers' },
            { value: 'mi', label: 'Miles' },
          ]}
        />
      </section>

      <ServerSettings />

      <section>
        {identityResetConfirming ? (
          <div role="group" aria-label="Confirm identity reset">
            <h3 className="text-sm font-semibold">Reset this app’s key?</h3>
            <p className="mt-2 text-sm leading-5 text-zinc-500">This removes this app’s keys, saved pairings and device preferences. You’ll need to pair again. Your devices and recordings are not erased.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button variant="secondary" disabled={identityResetBusy} onClick={() => setIdentityResetConfirming(false)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={identityResetBusy} onClick={() => void resetAppIdentity()}>
                {identityResetBusy ? 'Resetting…' : 'Reset app key'}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            className="flex min-h-11 w-full items-center justify-center gap-2 text-sm font-medium text-red-400"
            onClick={() => {
              setIdentityResetError('')
              setIdentityResetConfirming(true)
            }}
          >
            <RotateCcw size={16} /> Reset app key
          </Button>
        )}
        {identityResetError ? (
          <p role="alert" className="mt-3 text-sm text-red-400">
            {identityResetError}
          </p>
        ) : null}
      </section>
    </div>
  )
}
