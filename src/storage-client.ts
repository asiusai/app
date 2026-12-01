import { StorageClient } from './storage/client.ts'
import type { AppClient } from './app-client.ts'
import { deviceStorageOrigin } from './storage/storage-home.ts'
import type { AuthRequest } from './core/types.ts'

export const storageClient = async (app: AppClient, owner: string, signal?: AbortSignal) => {
  const storageOrigin = await deviceStorageOrigin(owner, signal)
  return StorageClient.create({
    publicKey: app.publicKey,
    baseUrl: storageOrigin,
    security: {
      request: (method, path, body) => app.authenticatedRequest('storage', path, { method: method as AuthRequest['method'], body, storageOrigin }),
      unwrapKey: (document, keyId) => app.unwrapRecordingKey(document, keyId),
    },
  })
}
