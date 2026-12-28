import { Database, MonitorSmartphone, RefreshCw, Smartphone, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { EXPIRY_OPTIONS, expiryTimestamp, formatExpiry, permissionsDescription, togglePermission, type ExpiryPreset } from './access-roles.tsx'
import { asiusSharingKeys, type AsiusSharingKeys, shareWithAsius } from './asius-sharing.ts'
import type { PeerPermissions } from './device-methods.ts'
import { SHARE_DATA_DESCRIPTION } from './settings-format.tsx'
import { Button } from './ui.tsx'

type AuthorizedPeer = { publicKey: string; label?: string; createdAt?: number; expiresAt?: number | null; permissions: PeerPermissions }

const PERMISSION_BUTTONS: { key: keyof PeerPermissions; label: string }[] = [
  { key: 'storage', label: 'Routes' },
  { key: 'read', label: 'Read' },
  { key: 'write', label: 'Write' },
]

/** The Asius mark in the current text color. */
const AsiusMark = ({ size }: { size: number }) => <span aria-hidden="true" className="asius-mark" style={{ width: size, height: size }} />

/** This app first, then Asius, then the other apps by key. */
const rank = (peer: AuthorizedPeer, self: string, asius?: string) => (peer.publicKey === self ? 0 : peer.publicKey === asius ? 1 : 2)

const peerIcon = (permissions: PeerPermissions) => (permissions.write ? Smartphone : permissions.read ? MonitorSmartphone : Database)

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
  /** This app's own permissions changed: reload the methods that it may call. */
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

  const changePermissions = async (publicKey: string, permissions: PeerPermissions) => {
    const request = generation.current
    setBusy(true)
    setError('')
    try {
      const updated = (await callMethod('setAuthorizedPeer', { publicKey, permissions })) as { permissions: PeerPermissions; expiresAt?: number | null }
      if (publicKey === appPublicKey) onSelfRoleChange()
      if (request === generation.current) {
        setPeers((current) => current?.map((peer) => (peer.publicKey === publicKey ? { ...peer, permissions: updated.permissions, expiresAt: updated.expiresAt ?? peer.expiresAt } : peer)))
      }
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  const changeExpiry = async (peer: AuthorizedPeer, preset: ExpiryPreset) => {
    const request = generation.current
    const expiresAt = expiryTimestamp(preset)
    setBusy(true)
    setError('')
    try {
      const updated = (await callMethod('setAuthorizedPeer', { publicKey: peer.publicKey, permissions: peer.permissions, expiresAt })) as {
        permissions: PeerPermissions
        expiresAt?: number | null
      }
      if (request === generation.current) {
        setPeers((current) =>
          current?.map((item) => (item.publicKey === peer.publicKey ? { ...item, permissions: updated.permissions, expiresAt: updated.expiresAt ?? null } : item)),
        )
      }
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
    await refresh()
  }

  const asiusListed = !!sharing && !!peers?.some((peer) => peer.publicKey === sharing.sharingPublicKey)

  return (
    <section aria-label="Authorized apps" className="settings-field">
      <div className="-my-2 flex items-center justify-between">
        <h2 className="settings-label">Authorized apps &amp; agents</h2>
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
            const Icon = peerIcon(peer.permissions)
            const expiryText = formatExpiry(peer.expiresAt)
            const description = isSelf
              ? `In use now · ${permissionsDescription(peer.permissions)}`
              : isAsius
                ? 'Reads your uploaded recordings'
                : permissionsDescription(peer.permissions)
            return (
              <div key={peer.publicKey} className="border-b border-(--sheet-border) last:border-b-0">
                <div className="flex min-h-15 items-center gap-3 py-2.5">
                  <span className="authorized-app-tile self-start sm:self-center" data-kind={isSelf ? 'self' : isAsius ? 'asius' : undefined}>
                    {isAsius ? <AsiusMark size={17} /> : <Icon size={18} aria-hidden="true" />}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <span className="app-row-text">
                      <span className="app-row-label truncate">{name}</span>
                      <span className="app-row-description">{expiryText ? `${description} · ${expiryText}` : description}</span>
                    </span>
                    {isAsius ? (
                      <span className="app-badge self-start sm:self-center">Recordings only</span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 self-start sm:self-center">
                        <div role="group" aria-label={`Permissions for ${name}`} className="flex flex-wrap gap-1.5">
                          {PERMISSION_BUTTONS.map(({ key, label }) => {
                            const active = peer.permissions[key]
                            const next = togglePermission(peer.permissions, key, !active)
                            return (
                              <Button
                                key={key}
                                aria-pressed={active}
                                disabled={busy || !next}
                                className={`rounded-md border px-2 py-1 text-xs font-medium transition ${
                                  active ? 'border-(--sheet-accent) bg-(--sheet-accent)/15 text-(--sheet-text)' : 'border-(--sheet-border) text-(--sheet-muted)'
                                }`}
                                onClick={() => next && void changePermissions(peer.publicKey, next)}
                              >
                                {label}
                              </Button>
                            )
                          })}
                        </div>
                        <select
                          aria-label={`Expiry for ${name}`}
                          disabled={busy}
                          value={expiryText ? 'current' : 'never'}
                          onChange={(event) => {
                            const next = event.currentTarget.value
                            if (next !== 'current') void changeExpiry(peer, next as ExpiryPreset)
                          }}
                          className="rounded-md border border-(--sheet-border) bg-(--sheet-surface) px-2 py-1 text-xs font-medium text-(--sheet-muted) transition hover:text-(--sheet-text) disabled:opacity-50"
                        >
                          {expiryText ? <option value="current">{expiryText}</option> : null}
                          {EXPIRY_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.value === 'never' ? 'Never expires' : `In ${option.label}`}
                            </option>
                          ))}
                        </select>
                      </div>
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
        </div>
      ) : null}
      {sharing && !loading && !asiusListed ? (
        <div className="flex flex-col gap-3 rounded-xl border border-(--sheet-border) bg-(--sheet-surface) p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="app-row-text">
            <span className="app-row-label">Share with Asius</span>
            <span className="app-row-description">{SHARE_DATA_DESCRIPTION}</span>
          </div>
          <Button variant="secondary" className="shrink-0" onClick={() => void share()} disabled={busy}>
            Share with Asius
          </Button>
        </div>
      ) : null}
    </section>
  )
}
