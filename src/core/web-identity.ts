import { createStorageIdentity, type StorageIdentity } from '../storage/key-wrap.ts'

export type WebIdentity = StorageIdentity
export type StoredWebIdentity = { v: 1; wrappingKey: CryptoKey; iv: Uint8Array; ciphertext: Uint8Array; publicKey: string; signingPublicKey: string; storagePublicKey: string }
const buffer = (value: Uint8Array) => new Uint8Array(value).buffer
const authenticatedMetadata = (value: StoredWebIdentity) => new TextEncoder().encode(JSON.stringify({
  v: value.v, publicKey: value.publicKey, signingPublicKey: value.signingPublicKey, storagePublicKey: value.storagePublicKey,
}))
async function createStoredIdentity(): Promise<StoredWebIdentity> {
  const root = crypto.getRandomValues(new Uint8Array(64))
  let identity: StorageIdentity | undefined
  try {
    identity = await createStorageIdentity(root)
    const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const stored: StoredWebIdentity = { v: 1, wrappingKey, iv: crypto.getRandomValues(new Uint8Array(12)), ciphertext: new Uint8Array(),
      publicKey: identity.publicKey, signingPublicKey: identity.signingPublicKey, storagePublicKey: identity.storagePublicKey }
    stored.ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buffer(stored.iv), additionalData: authenticatedMetadata(stored) }, wrappingKey, buffer(root)))
    return stored
  } finally {
    root.fill(0)
    identity?.signingKey.fill(0)
    identity?.storageKey.fill(0)
  }
}
async function openStoredIdentity(stored: StoredWebIdentity): Promise<WebIdentity> {
  const key = stored.wrappingKey
  if (stored.v !== 1 || !key || key.type !== 'secret' || key.extractable || key.algorithm.name !== 'AES-GCM' ||
      (key.algorithm as AesKeyAlgorithm).length !== 256 || key.usages.length !== 2 || !key.usages.includes('encrypt') || !key.usages.includes('decrypt') ||
      !(stored.iv instanceof Uint8Array) || stored.iv.length !== 12 || !(stored.ciphertext instanceof Uint8Array) || stored.ciphertext.length !== 80) {
    throw new Error('Invalid browser key properties')
  }
  const root = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buffer(stored.iv), additionalData: authenticatedMetadata(stored) }, key, buffer(stored.ciphertext)))
  try {
    const identity = await createStorageIdentity(root)
    if (identity.publicKey !== stored.publicKey || identity.signingPublicKey !== stored.signingPublicKey || identity.storagePublicKey !== stored.storagePublicKey) {
      identity.signingKey.fill(0); identity.storageKey.fill(0)
      throw new Error('Browser identity keys disagree')
    }
    return identity
  } finally { root.fill(0) }
}

export async function loadWebIdentity(reset = false, factory: IDBFactory = indexedDB): Promise<WebIdentity> {
  const candidate = await createStoredIdentity()
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('asius-identity', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('keys')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('Cannot open secure browser key storage', { cause: request.error }))
    request.onblocked = () => reject(new Error('Close other Asius tabs to update key storage'))
  })
  try {
    const stored = await new Promise<StoredWebIdentity>((resolve, reject) => {
      // Generate outside this transaction. IndexedDB serializes competing tabs.
      const tx = db.transaction('keys', 'readwrite')
      const store = tx.objectStore('keys')
      const request = store.get('identity')
      let result: StoredWebIdentity
      request.onsuccess = () => {
        result = reset || !request.result ? candidate : request.result
        if (reset || !request.result) store.put(result, 'identity')
      }
      tx.oncomplete = () => resolve(result)
      tx.onerror = tx.onabort = () => reject(new Error('Cannot read or save browser identity', { cause: tx.error }))
    })
    return await openStoredIdentity(stored)
  } catch (cause) {
    throw new Error('Cannot read or save browser identity. Reset identity in settings to replace invalid storage.', { cause })
  } finally { db.close() }
}
