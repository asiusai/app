import { z } from 'zod'
import { serverUrls } from './server-urls.ts'

/** "Share with Asius": the Asius sharing key is an authorized app with the storage role. It reads uploaded recordings and never connects. */
export const ASIUS_SHARING_LABEL = 'Asius'
const StorageConfig = z.object({ sharingPublicKey: z.string().min(1), sharingStoragePublicKey: z.string().min(1) })
type CallMethod = (method: string, params?: unknown) => Promise<unknown>
const Peers = z.object({ peers: z.array(z.object({ publicKey: z.string() })) })

/** The sharing keys that the storage server advertises (`/v1/config`). */
export async function asiusSharingKeys(storage = serverUrls.storage) {
  if (!storage) throw new Error('Set a storage server to share data with Asius.')
  const response = await fetch(`${storage}/v1/config`)
  if (!response.ok) throw new Error(`The storage server did not answer (HTTP ${response.status}).`)
  const config = StorageConfig.safeParse(await response.json())
  if (!config.success) throw new Error('This storage server does not offer sharing with Asius.')
  return config.data
}

export async function getAsiusSharing(callMethod: CallMethod) {
  const [keys, result] = await Promise.all([asiusSharingKeys(), callMethod('getAuthorizedPeers')])
  return Peers.parse(result).peers.some((peer) => peer.publicKey === keys.sharingPublicKey)
}

export async function setAsiusSharing(callMethod: CallMethod, enabled: boolean) {
  const keys = await asiusSharingKeys()
  if (enabled) await callMethod('setAuthorizedPeer', { publicKey: keys.sharingPublicKey, role: 'storage', storagePublicKey: keys.sharingStoragePublicKey, label: ASIUS_SHARING_LABEL })
  else await callMethod('removeAuthorizedPeer', { publicKey: keys.sharingPublicKey })
}
