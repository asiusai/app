import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { SettingsField, SettingsInput } from './settings-fields.tsx'
import { Button } from './ui.tsx'
import { busyMessage, deviceErrorMessage } from './device-errors.ts'

/** The device refuses SSH changes while busy. */
export const GithubSshKeys = ({ client, disabled, devicePublicKey, busy }: { client: AppClient; disabled?: boolean; devicePublicKey?: string; busy?: string }) => {
  const [keys, setKeys] = useState<{ username: string; count: number }>()
  const [draft, setDraft] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [readError, setReadError] = useState('')
  const generation = useRef(0)
  const read = useCallback(async () => {
    if (!devicePublicKey) return
    const version = ++generation.current
    const values = (await client.callMethod(devicePublicKey, 'getSettings', { names: ['GithubUsername', 'GithubSshKeys'] })) as Record<string, unknown>
    if (version !== generation.current) return
    setKeys({
      username: String(values.GithubUsername ?? ''),
      count: String(values.GithubSshKeys ?? '')
        .split('\n')
        .filter((key) => key.trim()).length,
    })
    setReadError('')
  }, [client, devicePublicKey])

  useEffect(() => {
    setKeys(undefined)
    setDraft(undefined)
    setReadError('')
    let active = true
    if (!disabled)
      void read().catch((error) => {
        if (active) setReadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      active = false
      generation.current++
    }
  }, [disabled, read])

  const username = draft ?? keys?.username ?? ''
  const locked = !keys || !devicePublicKey || disabled || !!busy || saving
  const changed = !!keys && username.trim() !== keys.username
  return (
    <SettingsField label="GitHub SSH keys" htmlFor="github-ssh-username">
      <form
        className="flex items-center gap-2"
        onSubmit={async (event) => {
          event.preventDefault()
          if (locked || !changed) return
          setSaving(true)
          setReadError('')
          try {
            await client.callMethod(devicePublicKey, 'setGithubUsername', { username: username.trim() }, 30_000)
            await read()
            setDraft(undefined)
          } catch (error) {
            setReadError(deviceErrorMessage(error))
          } finally {
            setSaving(false)
          }
        }}
      >
        <SettingsInput id="github-ssh-username" placeholder="GitHub username" autoCapitalize="none" autoCorrect="off" spellCheck={false} readOnly={locked} value={username} onChange={(event) => setDraft(event.currentTarget.value)} />
        <Button type="submit" variant={changed && !username.trim() ? 'danger' : 'primary'} disabled={locked || !changed}>
          {saving ? 'Saving…' : changed && !username.trim() ? 'Remove' : 'Save'}
        </Button>
      </form>
      {readError && (
        <p role="alert" className="settings-error">
          {readError}
        </p>
      )}
      {busy ? <p className="settings-hint">{busyMessage(busy)}</p> : null}
      {keys?.username && (
        <p className="settings-hint">
          {keys.count} {keys.count === 1 ? 'key' : 'keys'} installed
        </p>
      )}
    </SettingsField>
  )
}
