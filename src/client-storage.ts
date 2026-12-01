import { Capacitor } from '@capacitor/core'
import type { AppClient, AppClientState } from './app-client.ts'

import { NativeClient } from './core/native-client.ts'
import { WebAppClient } from './core/web-client.ts'
import { loadWebIdentity } from './core/web-identity.ts'

const CLIENT_STORAGE_KEY = 'asius-client-metadata'
export const IDENTITY_RESET_STORAGE_KEY = 'asius-identity-reset'

type StoredClientMetadata = {
  publicKey?: string
  peers?: AppClientState['peers']
}

export type ClientStorageDependencies = {
  isNativePlatform: () => boolean
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
  identities?: IDBFactory
}

const defaultDependencies: ClientStorageDependencies = {
  isNativePlatform: () => Capacitor.isNativePlatform(),
  local: {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => localStorage.removeItem(key),
    key: (index) => localStorage.key(index),
    get length() {
      return localStorage.length
    },
  },
}

let saveChain: Promise<void> = Promise.resolve()
const clientGenerations = new WeakMap<AppClient, string | null>()

const readMetadata = (dependencies: ClientStorageDependencies): StoredClientMetadata => {
  try {
    return JSON.parse(dependencies.local.getItem(CLIENT_STORAGE_KEY) ?? '{}') as StoredClientMetadata
  } catch {
    return {}
  }
}

const writeState = async (state: AppClientState, dependencies: ClientStorageDependencies) => {
  dependencies.local.setItem(CLIENT_STORAGE_KEY, JSON.stringify({ publicKey: state.publicKey, peers: state.peers }))
}

export const saveClientState = (client: AppClient, dependencies = defaultDependencies) => {
  const state = client.exportState()
  if (!clientGenerations.has(client)) clientGenerations.set(client, dependencies.local.getItem(IDENTITY_RESET_STORAGE_KEY))
  const generation = clientGenerations.get(client)
  saveChain = saveChain
    .catch(() => {})
    .then(() => {
      // Ignore delayed saves from the identity that was reset, including other tabs.
      if (generation !== dependencies.local.getItem(IDENTITY_RESET_STORAGE_KEY)) return
      if (client.native) return client.persist?.()
      return writeState(state, dependencies)
    })
  return saveChain
}

export const loadClient = async (dependencies = defaultDependencies) => {
  // Delete the retired raw-key format. Never import it into the protected identity.
  dependencies.local.removeItem('athena-example-client')
  const metadata = readMetadata(dependencies)
  const generation = dependencies.local.getItem(IDENTITY_RESET_STORAGE_KEY)
  const remember = (client: AppClient) => {
    clientGenerations.set(client, generation)
    return client
  }
  if (dependencies.isNativePlatform()) return remember(await NativeClient.load())
  const identity = await loadWebIdentity(false, dependencies.identities)
  const client = remember(WebAppClient.fromIdentity(identity, metadata.publicKey === identity.publicKey ? metadata.peers : {}))
  await saveClientState(client, dependencies)
  return client
}

export const resetClientIdentity = (dependencies = defaultDependencies): Promise<AppClient> => {
  const operation = saveChain
    .catch(() => {})
    .then(async () => {
      const client = dependencies.isNativePlatform() ? await NativeClient.load(true) : WebAppClient.fromIdentity(await loadWebIdentity(true, dependencies.identities))
      await writeState(client.exportState(), dependencies)
      for (let index = dependencies.local.length - 1; index >= 0; index--) {
        const key = dependencies.local.key(index)
        if (key && (key === 'asius-bluetooth-devices' || key === 'asius-last-device' || ['asius-device-cache:', 'asius-navigation-position:', 'device-view:'].some((prefix) => key.startsWith(prefix))))
          dependencies.local.removeItem(key)
      }
      dependencies.local.setItem(IDENTITY_RESET_STORAGE_KEY, client.publicKey)
      clientGenerations.set(client, client.publicKey)
      return client
    })
  saveChain = operation.then(
    () => {},
    () => {},
  )
  return operation
}
