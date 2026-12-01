import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './ui.tsx'

type AuthorizedPeer = { publicKey: string; label?: string; createdAt?: number }

export const AuthorizedApps = ({
  appPublicKey,
  callMethod,
  nameForPeer,
  onUnpairSelf,
}: {
  appPublicKey: string
  callMethod: (method: string, params?: unknown) => Promise<unknown>
  nameForPeer: (peer: AuthorizedPeer) => string
  onUnpairSelf: () => Promise<void>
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
    <section aria-label="Authorized apps">
      <div className="flex items-center justify-between px-1">
        <div>
          <h2 className="font-medium">Authorized apps</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{peers ? `${peers.length} app${peers.length === 1 ? '' : 's'} can control this device` : 'Apps with access on this device'}</p>
        </div>
        <Button aria-label="Refresh authorized apps" variant="icon" onClick={() => void refresh()} disabled={loading || busy}>
          <RefreshCw size={17} />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-3 rounded-xl bg-red-500/10 p-3 text-sm text-red-400">
          {error}
        </p>
      ) : null}
      <div className="mt-3 overflow-hidden">
        {loading ? (
          <p role="status" className="py-6 text-center text-sm text-zinc-500">
            Loading authorized apps…
          </p>
        ) : null}
        {peers?.map((peer) => {
          const isSelf = peer.publicKey === appPublicKey
          const name = isSelf ? 'This app' : nameForPeer(peer)
          return (
            <div key={peer.publicKey} className="border-b border-white/[0.07] px-1 last:border-b-0">
              <div className="flex min-h-16 items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{name}</div>
                  <div className="mt-0.5 truncate text-xs text-zinc-600">
                    {peer.publicKey.slice(0, 8)}...{peer.publicKey.slice(-6)}
                  </div>
                </div>
                <Button aria-label={`Unpair ${name}`} className="min-h-11 px-3 text-sm font-medium text-red-400 active:bg-red-500/10" onClick={() => setConfirming(peer.publicKey)} disabled={busy || confirming === peer.publicKey}>
                  Unpair
                </Button>
              </div>
              {confirming === peer.publicKey ? (
                <div className="grid gap-3 pb-4">
                  <p className="text-sm text-zinc-500">
                    {isSelf ? 'Revoke this app’s access and forget this device? You will need to pair again to reconnect.' : `Revoke access for ${name}? It will need to pair again to control this device.`}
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
        {peers?.length === 0 ? <p className="py-6 text-center text-sm text-zinc-500">No authorized apps reported.</p> : null}
      </div>
    </section>
  )
}
