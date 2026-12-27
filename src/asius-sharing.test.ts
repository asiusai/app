import { afterEach, expect, mock, test } from 'bun:test'
import { ASIUS_SHARING_LABEL, asiusSharingKeys, shareWithAsius } from './asius-sharing.ts'
import { STORAGE_PERMISSIONS } from './device-methods.ts'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const serve = (config: unknown) => {
  globalThis.fetch = mock(async () => Response.json(config)) as unknown as typeof fetch
}

test('Share with Asius adds the Asius key as a storage peer', async () => {
  serve({ sharingPublicKey: 'asius-key', sharingStoragePublicKey: 'asius-storage' })
  const callMethod = mock(async () => null)
  await shareWithAsius(callMethod)
  expect(callMethod).toHaveBeenCalledWith('setAuthorizedPeer', { publicKey: 'asius-key', permissions: STORAGE_PERMISSIONS, storagePublicKey: 'asius-storage', label: ASIUS_SHARING_LABEL })
})

test('Share with Asius reuses keys that the caller already loaded', async () => {
  globalThis.fetch = mock(async () => {
    throw new Error('no fetch expected')
  }) as unknown as typeof fetch
  const callMethod = mock(async () => null)
  await shareWithAsius(callMethod, { sharingPublicKey: 'asius-key', sharingStoragePublicKey: 'asius-storage' })
  expect(callMethod).toHaveBeenCalledTimes(1)
})

test('a storage server without sharing keys refuses', async () => {
  serve({})
  await expect(asiusSharingKeys('https://storage.example')).rejects.toThrow('does not offer sharing')
  await expect(shareWithAsius(async () => null)).rejects.toThrow('does not offer sharing')
})
