import { z } from 'zod'
import { STORAGE_PERMISSIONS } from './device-methods.ts'
import { serverUrls } from './server-urls.ts'

/** "Share with Asius": the Asius sharing key is an authorized peer with storage permission only. It reads uploaded recordings and never connects. */
export const ASIUS_SHARING_LABEL = 'Asius'
const StorageConfig = z.object({ sharingPublicKey: z.string().min(1), sharingStoragePublicKey: z.string().min(1) })
export type AsiusSharingKeys = z.infer<typeof StorageConfig>
type CallMethod = (method: string, params?: unknown) => Promise<unknown>

/** The sharing keys that the storage server advertises (`/v1/config`). */
export async function asiusSharingKeys(storage = serverUrls.storage) {
  if (!storage) throw new Error('Set a storage server to share data with Asius.')
  const response = await fetch(`${storage}/v1/config`)
  if (!response.ok) throw new Error(`The storage server did not answer (HTTP ${response.status}).`)
  const config = StorageConfig.safeParse(await response.json())
  if (!config.success) throw new Error('This storage server does not offer sharing with Asius.')
  return config.data
}

/** Adds the Asius sharing key. Access removes it like any other authorized peer. */
export async function shareWithAsius(callMethod: CallMethod, keys?: AsiusSharingKeys) {
  const { sharingPublicKey, sharingStoragePublicKey } = keys ?? (await asiusSharingKeys())
  await callMethod('setAuthorizedPeer', { publicKey: sharingPublicKey, permissions: STORAGE_PERMISSIONS, storagePublicKey: sharingStoragePublicKey, label: ASIUS_SHARING_LABEL })
}
