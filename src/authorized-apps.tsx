import { ChevronDown, Database, MonitorSmartphone, RefreshCw, Smartphone, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { expiryTimestamp, formatExpiry, PermissionBadges, PermissionsPicker, type ExpiryPreset } from './access-roles.tsx'
import { asiusSharingKeys, type AsiusSharingKeys, shareWithAsius } from './asius-sharing.ts'
import type { PeerPermissions } from './device-methods.ts'
import { SHARE_DATA_DESCRIPTION } from './settings-format.tsx'
import { Button } from './ui.tsx'

type AuthorizedPeer = { publicKey: string; label?: string; createdAt?: number; expiresAt?: number | null; permissions: PeerPermissions }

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
  const [expandedKey, setExpandedKey] = useState<string>()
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
      setExpandedKey((current) => (current === publicKey ? undefined : current))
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
            const expanded = !isAsius && expandedKey === peer.publicKey
            return (
              <div key={peer.publicKey} className="border-b border-(--sheet-border) last:border-b-0">
                {isAsius ? (
                  <div className="flex min-h-16 items-center gap-3 py-3">
                    <span className="authorized-app-tile" data-kind="asius">
                      <AsiusMark size={17} />
                    </span>
                    <span className="app-row-text">
                      <span className="app-row-label truncate">{name}</span>
                      <span className="app-row-description">Reads your uploaded recordings</span>
                      <span className="mt-1 flex">
                        <span className="app-badge">Recordings only</span>
                      </span>
                    </span>
                    <Button
                      aria-label="Stop sharing with Asius"
                      title="Stop sharing with Asius"
                      variant="icon"
                      className="-mr-2 shrink-0 text-(--sheet-muted) hover:text-(--sheet-red)"
                      onClick={() => setConfirming(peer.publicKey)}
                      disabled={busy || confirming === peer.publicKey}
                    >
                      <X size={17} />
                    </Button>
                  </div>
                ) : (
                  <Button
                    aria-expanded={expanded}
                    aria-label={`Access for ${name}`}
                    className="flex min-h-16 w-full items-center gap-3 py-3 text-left"
                    onClick={() => {
                      setExpandedKey((current) => (current === peer.publicKey ? undefined : peer.publicKey))
                      setConfirming(undefined)
                    }}
                  >
                    <span className="authorized-app-tile" data-kind={isSelf ? 'self' : undefined}>
                      <Icon size={18} aria-hidden="true" />
                    </span>
                    <span className="app-row-text">
                      <span className="flex items-center gap-2">
                        <span className="app-row-label truncate">{name}</span>
                        {isSelf ? <span className="app-badge is-info">In use</span> : null}
                      </span>
                      <PermissionBadges permissions={peer.permissions} expiresAt={peer.expiresAt} />
                    </span>
                    <ChevronDown
                      size={18}
                      aria-hidden="true"
                      className={`shrink-0 text-(--sheet-muted) transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
                    />
                  </Button>
                )}

                {expanded ? (
                  <div className="grid gap-3 pb-4">
                    <PermissionsPicker
                      variant="inset"
                      value={peer.permissions}
                      disabled={busy}
                      onChange={(next) => void changePermissions(peer.publicKey, next)}
                      expiry={expiryText ? 'current' : 'never'}
                      expiryCurrentLabel={expiryText}
                      expiryAriaLabel={`Expiry for ${name}`}
                      onExpiryChange={(preset) => void changeExpiry(peer, preset)}
                    />
                    {confirming === peer.publicKey ? (
                      <div className="grid gap-3 pt-1">
                        <p className="settings-hint text-[13px]">
                          {isSelf
                            ? 'Revoke this app’s access and forget this device? You will need to pair again to reconnect.'
                            : `Revoke access for ${name}? It will need to pair again to use this device.`}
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
                    ) : (
                      <Button variant="danger" className="w-full" onClick={() => setConfirming(peer.publicKey)} disabled={busy}>
                        {isSelf ? 'Revoke this app' : `Unpair ${name}`}
                      </Button>
                    )}
                  </div>
                ) : null}

                {isAsius && confirming === peer.publicKey ? (
                  <div className="grid gap-3 pb-3.5">
                    <p className="settings-hint text-[13px]">Stop sharing with Asius? Asius can no longer read your uploaded recordings.</p>
                    <div className="grid grid-cols-2 gap-3">
                      <Button variant="secondary" onClick={() => setConfirming(undefined)} disabled={busy}>
                        Cancel
                      </Button>
                      <Button variant="danger" onClick={() => void unpair(peer.publicKey)} disabled={busy}>
                        {busy ? 'Stopping…' : 'Stop sharing'}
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
        <div className="app-card flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <span className="authorized-app-tile" data-kind="asius">
              <AsiusMark size={17} />
            </span>
            <div className="app-row-text">
              <span className="app-row-label">Share with Asius</span>
              <span className="app-row-description">{SHARE_DATA_DESCRIPTION}</span>
            </div>
          </div>
          <Button variant="secondary" className="shrink-0" onClick={() => void share()} disabled={busy}>
            Share recordings
          </Button>
        </div>
      ) : null}
    </section>
  )
}
