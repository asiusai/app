import { describe, expect, it } from 'bun:test'
import { IDBFactory } from 'fake-indexeddb'
import { type ClientStorageDependencies, loadClient, resetClientIdentity, saveClientState } from './client-storage.ts'
import { loadWebIdentity, type StoredWebIdentity } from './core/web-identity.ts'

class MemoryStorage {
  private values = new Map<string, string>()
  getItem = (key: string) => this.values.get(key) ?? null
  setItem = (key: string, value: string) => this.values.set(key, value)
  removeItem = (key: string) => this.values.delete(key)
  key = (index: number) => [...this.values.keys()][index] ?? null
  get length() {
    return this.values.size
  }
}
const dependencies = (): ClientStorageDependencies => ({ isNativePlatform: () => false, local: new MemoryStorage(), identities: new IDBFactory() })

async function readStored(factory: IDBFactory): Promise<StoredWebIdentity> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open('asius-identity', 1)
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction('keys').objectStore('keys').get('identity')
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error)
    })
  } finally { db.close() }
}

describe('protected browser identity', () => {
  it.each(['publicKey', 'signingPublicKey', 'storagePublicKey'] as const)('rejects mismatched %s without replacing stored keys', async (field) => {
    const factory = new IDBFactory()
    const original = await loadWebIdentity(false, factory)
    const other = await loadWebIdentity(false, new IDBFactory())
    const stored = await readStored(factory)
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('asius-identity', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite')
      tx.objectStore('keys').put({ ...stored, [field]: other[field] }, 'identity')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    await expect(loadWebIdentity(false, factory)).rejects.toThrow('Reset identity')
    await expect(loadWebIdentity(false, factory)).rejects.toThrow('Reset identity')
    expect((await loadWebIdentity(true, factory)).publicKey).not.toBe(original.publicKey)
  })

  it('stores only an encrypted root and a non-extractable wrapping key', async () => {
    const store = dependencies()
    store.local.setItem('athena-example-client', JSON.stringify({ privateKey: 'retired-secret' }))
    const client = await loadClient(store)
    const identity = await loadWebIdentity(false, store.identities)
    expect(identity.publicKey).toBe(client.publicKey)
    expect(store.local.getItem('athena-example-client')).toBeNull()
    expect(client.exportState()).not.toHaveProperty('privateKey')
    expect(store.local.getItem('asius-client-metadata')).not.toContain('retired-secret')
    const stored = await readStored(store.identities!)
    expect(stored.wrappingKey.extractable).toBe(false)
    expect(stored.ciphertext).toHaveLength(80)
    expect(stored).not.toHaveProperty('signingKey')
    expect(stored).not.toHaveProperty('storageKey')
    expect(stored).not.toHaveProperty('root')
    await expect(crypto.subtle.exportKey('raw', stored.wrappingKey)).rejects.toThrow()
  })
  it('serializes concurrent first loads without replacing another tab identity', async () => {
    const store = dependencies()
    const clients = await Promise.all(Array.from({ length: 8 }, () => loadClient(store)))
    expect(new Set(clients.map((client) => client.publicKey)).size).toBe(1)
  })
  it('resets keys and paired caches without allowing an old save to restore them', async () => {
    const store = dependencies()
    const previous = await loadClient(store)
    const peer = (await loadWebIdentity(true, new IDBFactory())).publicKey
    previous.peers[peer] = { publicKey: peer, label: 'Device' }
    await saveClientState(previous, store)
    const caches = ['asius-bluetooth-devices', 'asius-last-device', 'asius-device-cache:device', 'asius-navigation-position:device', 'device-view:device']
    for (const key of caches) store.local.setItem(key, 'old')
    store.local.setItem('asius-theme', 'light')
    const next = await resetClientIdentity(store)
    await saveClientState(previous, store)
    const restored = await loadClient(store)
    expect(restored.publicKey).toBe(next.publicKey)
    expect(next.publicKey).not.toBe(previous.publicKey)
    expect(restored.peers).toEqual({})
    for (const key of caches) expect(store.local.getItem(key)).toBeNull()
    expect(store.local.getItem('asius-theme')).toBe('light')
  })
})
