import { Github, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { Button, IconButton } from './ui.tsx'

export const GithubSshKeys = ({ client, disabled, devicePublicKey, ignitionOff }: { client: AppClient; disabled?: boolean; devicePublicKey?: string; ignitionOff: boolean }) => {
  const [githubUsername, setGithubUsername] = useState('')
  const [savedGithubUsername, setSavedGithubUsername] = useState('')
  const [sshKeyCount, setSshKeyCount] = useState(0)
  const [githubStatus, setGithubStatus] = useState('')
  const [githubBusy, setGithubBusy] = useState(false)
  const githubEdited = useRef(false)
  const githubReadGeneration = useRef(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: A device change must clear its unsaved username.
  useEffect(() => {
    githubEdited.current = false
    setGithubUsername('')
    setSavedGithubUsername('')
    setSshKeyCount(0)
  }, [devicePublicKey])

  const readGithubKeys = useCallback(
    async (replaceDraft = false) => {
      if (disabled || !devicePublicKey) return
      const generation = ++githubReadGeneration.current
      const { GithubUsername: username, GithubSshKeys: keys } = (await client.callMethod(devicePublicKey, 'getParams', { names: ['GithubUsername', 'GithubSshKeys'] })) as Record<string, unknown>
      if (generation !== githubReadGeneration.current) return
      const savedUsername = String(username ?? '')
      if (replaceDraft || !githubEdited.current) {
        setGithubUsername(savedUsername)
        githubEdited.current = false
      }
      setSavedGithubUsername(savedUsername)
      setSshKeyCount(
        String(keys ?? '')
          .split('\n')
          .filter((key) => key.trim()).length,
      )
    },
    [client, devicePublicKey, disabled],
  )

  useEffect(() => {
    setGithubStatus('')
    if (disabled || !devicePublicKey) return
    let active = true
    void readGithubKeys().catch((error) => {
      if (active) setGithubStatus(error instanceof Error ? error.message : String(error))
    })
    return () => {
      active = false
      githubReadGeneration.current++
    }
  }, [devicePublicKey, disabled, readGithubKeys])

  const saveGithubKeys = useCallback(
    async (username: string) => {
      if (disabled || !devicePublicKey || !ignitionOff) return
      setGithubBusy(true)
      setGithubStatus('')
      try {
        await client.callMethod(devicePublicKey, 'setGithubUsername', { username: username.trim() }, 30_000)
        await readGithubKeys(true)
        setGithubStatus(username.trim() ? 'SSH keys installed.' : 'SSH keys removed.')
      } catch (error) {
        setGithubStatus(error instanceof Error ? error.message : String(error))
      } finally {
        setGithubBusy(false)
      }
    },
    [client, devicePublicKey, disabled, ignitionOff, readGithubKeys],
  )

  return (
    <section>
      <label htmlFor="github-ssh-username" className="mb-2 flex items-center gap-2 px-1 text-sm font-medium text-zinc-400">
        <Github size={15} /> GitHub SSH keys
      </label>
      <div className="app-input-group flex h-11 items-center overflow-hidden rounded-xl border border-white/[0.08] transition-colors">
        <span className="pl-3 text-sm text-zinc-600">@</span>
        <input
          className="h-full min-w-0 flex-1 px-1 !bg-transparent text-sm outline-none placeholder:text-zinc-600 disabled:cursor-not-allowed"
          id="github-ssh-username"
          value={githubUsername}
          onChange={(event) => {
            githubEdited.current = true
            setGithubUsername(event.target.value)
          }}
          placeholder="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={githubBusy}
        />
        <Button
          className="h-7 border-l border-white/[0.08] px-4 text-sm font-medium text-blue-400 disabled:text-zinc-700"
          onClick={() => void saveGithubKeys(githubUsername)}
          disabled={disabled || !ignitionOff || githubBusy || !githubUsername.trim() || githubUsername.trim() === savedGithubUsername}
        >
          {githubBusy ? 'Saving…' : 'Save'}
        </Button>
        {savedGithubUsername ? (
          <IconButton label="Remove GitHub SSH keys" className="grid size-9 shrink-0 place-items-center text-zinc-500 active:text-red-400" onClick={() => void saveGithubKeys('')} disabled={disabled || !ignitionOff || githubBusy}>
            <X size={15} />
          </IconButton>
        ) : null}
      </div>
      {githubStatus || savedGithubUsername ? (
        <p className={`mt-1.5 px-1 text-xs ${githubStatus && !githubStatus.includes('installed') && !githubStatus.includes('removed') ? 'text-red-400' : 'text-zinc-500'}`}>
          {githubStatus || (savedGithubUsername ? `${sshKeyCount} key${sshKeyCount === 1 ? '' : 's'} installed` : 'No GitHub SSH keys installed.')}
        </p>
      ) : null}
    </section>
  )
}
