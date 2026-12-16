import { Database, MonitorSmartphone, RefreshCw, Smartphone, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppRole } from './device-methods.ts'
import { Button, Select } from './ui.tsx'

type AuthorizedPeer = { publicKey: string; label?: string; createdAt?: number; role: AppRole }
const ROLE_ICONS = { write: Smartphone, read: MonitorSmartphone, storage: Database }
const COMPACT_ROLES = [
  { value: 'write' as const, label: 'Write' },
  { value: 'read' as const, label: 'Read' },
  { value: 'storage' as const, label: 'Storage' },
]

export const AuthorizedApps = ({
  appPublicKey,
  callMethod,
  nameForPeer,
  onUnpairSelf,
  onSelfRoleChange,
}: {
  appPublicKey: string
  callMethod: (method: string, params?: unknown) => Promise<unknown>
  nameForPeer: (peer: AuthorizedPeer) => string
  onUnpairSelf: () => Promise<void>
  /** This app's own role changed: reload the methods that it may call. */
  onSelfRoleChange: () => void
}) => {
  const [peers, setPeers] = useState<AuthorizedPeer[]>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<string>()
  const generation = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++generation.current
    setLoading(true)
    setPeers(undefined)
    setConfirming(undefined)
    setError('')
    try {
      const result = (await callMethod('getAuthorizedPeers')) as { peers: AuthorizedPeer[] }
      if (request === generation.current) setPeers([...result.peers].sort((a, b) => a.publicKey.localeCompare(b.publicKey)))
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [callMethod])

  useEffect(() => {
    void refresh()
    return () => {
      generation.current++
    }
  }, [refresh])

  const changeRole = async (publicKey: string, role: AppRole) => {
    const request = generation.current
    setBusy(true)
    setError('')
    try {
      await callMethod('setAuthorizedPeer', { publicKey, role })
      if (publicKey === appPublicKey) onSelfRoleChange()
      if (request === generation.current) setPeers((current) => current?.map((peer) => (peer.publicKey === publicKey ? { ...peer, role } : peer)))
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  const unpair = async (publicKey: string) => {
    const request = generation.current
    setBusy(true)
    setError('')
    try {
      const result = (await callMethod('removeAuthorizedPeer', { publicKey })) as { removed: boolean }
      if (typeof result.removed !== 'boolean') throw new Error('The device did not confirm unpairing. Refresh and try again.')
      // A false result means the app was already absent from the device's list.
      if (publicKey === appPublicKey) await onUnpairSelf()
      if (request !== generation.current) return
      setPeers((current) => current?.filter((peer) => peer.publicKey !== publicKey))
      setConfirming(undefined)
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  return (
    <section aria-label="Authorized apps" className="settings-field">
      <div className="-my-2 flex items-center justify-between">
        <h2 className="settings-label">Authorized apps</h2>
        <Button aria-label="Refresh authorized apps" variant="icon" className="-mr-2" onClick={() => void refresh()} disabled={loading || busy}>
          <RefreshCw size={17} />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="app-notice is-error">
          {error}
        </p>
      ) : null}
      {loading || peers ? (
        <div className="app-list">
          {loading ? (
            <p role="status" className="py-5 text-center text-sm text-(--sheet-muted)">
              Loading authorized apps…
            </p>
          ) : null}
          {peers?.map((peer) => {
            const isSelf = peer.publicKey === appPublicKey
            const name = isSelf ? 'This app' : nameForPeer(peer)
            const Icon = ROLE_ICONS[peer.role]
            return (
              <div key={peer.publicKey} className="border-b border-(--sheet-border) last:border-b-0">
                <div className="flex min-h-15 items-center gap-2.5 py-2">
                  <span className="app-row-icon shrink-0">
                    <Icon size={20} />
                  </span>
                  <span className="app-row-label min-w-0 flex-1 truncate">{name}</span>
                  {/* The device refuses a change that leaves no app with full access. */}
                  <Select<AppRole>
                    ariaLabel={`Access for ${name}`}
                    className="app-select-compact"
                    value={peer.role}
                    disabled={busy}
                    onChange={(role) => void changeRole(peer.publicKey, role)}
                    options={COMPACT_ROLES}
                  />
                  <Button
                    aria-label={`Unpair ${name}`}
                    title={`Unpair ${name}`}
                    variant="icon"
                    className="-mr-2 shrink-0 text-(--sheet-muted) hover:text-(--sheet-red)"
                    onClick={() => setConfirming(peer.publicKey)}
                    disabled={busy || confirming === peer.publicKey}
                  >
                    <X size={17} />
                  </Button>
                </div>
                {confirming === peer.publicKey ? (
                  <div className="grid gap-3 pb-3.5">
                    <p className="settings-hint text-[13px]">
                      {isSelf ? 'Revoke this app’s access and forget this device? You will need to pair again to reconnect.' : `Revoke access for ${name}? It will need to pair again to use this device.`}
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                      <Button variant="secondary" onClick={() => setConfirming(undefined)} disabled={busy}>
                        Cancel
                      </Button>
                      <Button variant="danger" onClick={() => void unpair(peer.publicKey)} disabled={busy}>
                        {busy ? 'Unpairing…' : 'Unpair'}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
          {peers?.length === 0 ? <p className="py-5 text-center text-sm text-(--sheet-muted)">No authorized apps reported.</p> : null}
        </div>
      ) : null}
    </section>
  )
}
