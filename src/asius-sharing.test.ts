import { afterEach, expect, mock, test } from 'bun:test'
import { ASIUS_SHARING_LABEL, getAsiusSharing, setAsiusSharing } from './asius-sharing.ts'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const serve = (config: unknown) => {
  globalThis.fetch = mock(async () => Response.json(config)) as unknown as typeof fetch
}

test('Share with Asius adds and removes the Asius key as a storage peer', async () => {
  serve({ sharingPublicKey: 'asius-key', sharingStoragePublicKey: 'asius-storage' })
  const peers: { publicKey: string }[] = []
  const callMethod = mock(async (method: string, params?: unknown) => {
    const value = params as { publicKey: string }
    if (method === 'getAuthorizedPeers') return { peers }
    if (method === 'setAuthorizedPeer') peers.push({ publicKey: value.publicKey })
    if (method === 'removeAuthorizedPeer') peers.splice(peers.findIndex((peer) => peer.publicKey === value.publicKey), 1)
    return { removed: true }
  })
  expect(await getAsiusSharing(callMethod)).toBe(false)
  await setAsiusSharing(callMethod, true)
  expect(callMethod).toHaveBeenCalledWith('setAuthorizedPeer', { publicKey: 'asius-key', role: 'storage', storagePublicKey: 'asius-storage', label: ASIUS_SHARING_LABEL })
  expect(await getAsiusSharing(callMethod)).toBe(true)
  await setAsiusSharing(callMethod, false)
  expect(await getAsiusSharing(callMethod)).toBe(false)
})

test('a storage server without sharing keys refuses', async () => {
  serve({})
  await expect(setAsiusSharing(async () => null, true)).rejects.toThrow('does not offer sharing')
})
