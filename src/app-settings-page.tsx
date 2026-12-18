import { SettingsField } from './settings-fields.tsx'
import { Monitor, Moon, Sun } from 'lucide-react'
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
    <div className="settings-page">
      <div className="settings-preferences">
        <SettingsField label="Appearance">
          <SegmentedControl
            value={themePreference}
            onChange={setThemePreference}
            options={[
              { value: 'system', label: 'System', icon: <Monitor size={17} /> },
              { value: 'light', label: 'Light', icon: <Sun size={17} /> },
              { value: 'dark', label: 'Dark', icon: <Moon size={17} /> },
            ]}
          />
        </SettingsField>

        <SettingsField label="Distance units" hint="Used in app maps and recorded drives.">
          <SegmentedControl
            value={distanceUnit}
            onChange={setDistanceUnit}
            options={[
              { value: 'km', label: 'Kilometers' },
              { value: 'mi', label: 'Miles' },
            ]}
          />
        </SettingsField>
      </div>
      <PublicKeyField key={client.publicKey} publicKey={client.publicKey} owner="app" />
      <ServerSettings />

      <section className="settings-footer">
        {identityResetConfirming ? (
          <div role="group" aria-label="Confirm identity reset">
            <h3 className="text-sm font-semibold">Reset this app’s key?</h3>
            <p className="mt-2 text-sm leading-5 text-[var(--sheet-muted)]">This removes this app’s keys, saved pairings and device preferences. You’ll need to pair again. Your devices and recordings are not erased.</p>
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
            variant="danger"
            className="w-full"
            onClick={() => {
              setIdentityResetError('')
              setIdentityResetConfirming(true)
            }}
          >
            Reset app key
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
