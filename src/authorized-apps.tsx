import { Database, MonitorSmartphone, RefreshCw, Smartphone, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ROLE_DESCRIPTIONS, ROLE_OPTIONS } from './access-roles.tsx'
import { asiusSharingKeys, type AsiusSharingKeys, shareWithAsius } from './asius-sharing.ts'
import type { AppRole } from './device-methods.ts'
import { SHARE_DATA_DESCRIPTION } from './settings-format.tsx'
import { Button, Select } from './ui.tsx'

type AuthorizedPeer = { publicKey: string; label?: string; createdAt?: number; role: AppRole }
const ROLE_ICONS = { write: Smartphone, read: MonitorSmartphone, storage: Database }

/** The Asius mark in the current text color. */
const AsiusMark = ({ size }: { size: number }) => <span aria-hidden="true" className="asius-mark" style={{ width: size, height: size }} />

/** This app first, then Asius, then the other apps by key. */
const rank = (peer: AuthorizedPeer, self: string, asius?: string) => (peer.publicKey === self ? 0 : peer.publicKey === asius ? 1 : 2)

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
  const [sharing, setSharing] = useState<AsiusSharingKeys>()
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
    // Without sharing keys from the storage server, Asius is an ordinary row and the share button stays hidden.
    const keys = asiusSharingKeys().catch(() => undefined)
    try {
      const result = (await callMethod('getAuthorizedPeers')) as { peers: AuthorizedPeer[] }
      const loaded = await keys
      if (request !== generation.current) return
      setSharing(loaded)
      setPeers([...result.peers].sort((a, b) => rank(a, appPublicKey, loaded?.sharingPublicKey) - rank(b, appPublicKey, loaded?.sharingPublicKey) || a.publicKey.localeCompare(b.publicKey)))
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [appPublicKey, callMethod])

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

  const share = async () => {
    if (!sharing) return
    setBusy(true)
    setError('')
    try {
      await shareWithAsius(callMethod, sharing)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      return
    } finally {
      setBusy(false)
    }
    // The device list is the source of truth: Asius appears there and the button goes away.
    await refresh()
  }

  const asiusListed = !!sharing && !!peers?.some((peer) => peer.publicKey === sharing.sharingPublicKey)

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
            const isAsius = !isSelf && peer.publicKey === sharing?.sharingPublicKey
            const name = isSelf ? 'This app' : isAsius ? 'Asius' : nameForPeer(peer)
            const Icon = ROLE_ICONS[peer.role]
            return (
              <div key={peer.publicKey} className="border-b border-(--sheet-border) last:border-b-0">
                <div className="flex min-h-15 items-center gap-3 py-2.5">
                  <span className="authorized-app-tile self-start sm:self-center" data-kind={isSelf ? 'self' : isAsius ? 'asius' : undefined}>
                    {isAsius ? <AsiusMark size={17} /> : <Icon size={18} aria-hidden="true" />}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <span className="app-row-text">
                      <span className="app-row-label truncate">{name}</span>
                      <span className="app-row-description">{isSelf ? `In use now · ${ROLE_DESCRIPTIONS[peer.role]}` : isAsius ? 'Reads your uploaded recordings' : ROLE_DESCRIPTIONS[peer.role]}</span>
                    </span>
                    {/* Asius keeps the storage role. The device refuses a change that leaves no app with full access. */}
                    {isAsius ? (
                      <span className="app-badge self-start sm:self-center">Recordings only</span>
                    ) : (
                      <Select<AppRole>
                        ariaLabel={`Access for ${name}`}
                        className="app-select-compact self-start sm:self-center"
                        value={peer.role}
                        disabled={busy}
                        onChange={(role) => void changeRole(peer.publicKey, role)}
                        options={ROLE_OPTIONS}
                      />
                    )}
                  </div>
                  <Button
                    aria-label={isAsius ? 'Stop sharing with Asius' : `Unpair ${name}`}
                    title={isAsius ? 'Stop sharing with Asius' : `Unpair ${name}`}
                    variant="icon"
                    className="-mr-2 shrink-0 self-start text-(--sheet-muted) hover:text-(--sheet-red) sm:self-center"
                    onClick={() => setConfirming(peer.publicKey)}
                    disabled={busy || confirming === peer.publicKey}
                  >
                    <X size={17} />
                  </Button>
                </div>
                {confirming === peer.publicKey ? (
                  <div className="grid gap-3 pb-3.5">
                    <p className="settings-hint text-[13px]">
                      {isSelf
                        ? 'Revoke this app’s access and forget this device? You will need to pair again to reconnect.'
                        : isAsius
                          ? 'Stop sharing with Asius? Asius can no longer read your uploaded recordings.'
                          : `Revoke access for ${name}? It will need to pair again to use this device.`}
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                      <Button variant="secondary" onClick={() => setConfirming(undefined)} disabled={busy}>
                        Cancel
                      </Button>
                      <Button variant="danger" onClick={() => void unpair(peer.publicKey)} disabled={busy}>
                        {busy ? (isAsius ? 'Stopping…' : 'Unpairing…') : isAsius ? 'Stop sharing' : 'Unpair'}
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
      {peers && sharing && !asiusListed ? (
        <div className="grid gap-2">
          <Button variant="secondary" className="w-full" onClick={() => void share()} disabled={busy}>
            <AsiusMark size={16} /> {busy ? 'Sharing…' : 'Share with Asius'}
          </Button>
          <p className="settings-hint text-center text-[13px]">{SHARE_DATA_DESCRIPTION}</p>
        </div>
      ) : null}
    </section>
  )
}
