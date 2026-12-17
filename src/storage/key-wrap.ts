import { fromBase64Url, toBase64Url } from '../device/crypto.ts'
import { canonical, createIdentity, type Identity } from '../device/session.ts'
import { xwing, recordingKeyFromRoot } from '../device/pqc.ts'
import { STORAGE_PROTOCOL } from '../protocols.ts'

export type StorageIdentity = Identity & { storageKey: Uint8Array; storagePublicKey: string }
export type StorageReader = { publicKey: string; storagePublicKey: string }
export type StorageGrant = { v: typeof STORAGE_PROTOCOL; alg: 'XWING-HKDF-SHA384-A256GCM'; from: string; to: string; keyId: string; kem: string; iv: string; ciphertext: string }
const bytes = (value: Uint8Array) => new Uint8Array(value).buffer
const text = (value: string) => new TextEncoder().encode(value)
export async function createStorageIdentity(root?: Uint8Array): Promise<StorageIdentity> {
  const seed = root ?? crypto.getRandomValues(new Uint8Array(64))
  try {
    const identity = await createIdentity(seed)
    const pair = recordingKeyFromRoot(seed)
    return { ...identity, storageKey: pair.secretKey, storagePublicKey: toBase64Url(pair.publicKey) }
  } finally { if (!root) seed.fill(0) }
}
async function wrappingKey(shared: Uint8Array, owner: string, keyId: string, from: string, to: string) {
  try {
    const hkdf = await crypto.subtle.importKey('raw', bytes(shared), 'HKDF', false, ['deriveKey'])
    return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-384', salt: text(`asius-data-access-xwing-v1:${owner}:${keyId}`), info: text(`${from}:${to}`) }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  } finally { shared.fill(0) }
}
export async function wrapStorageKey(folderKey: Uint8Array, owner: string, keyId: string, recipient: StorageReader): Promise<StorageGrant> {
  if (folderKey.length !== 32) throw new Error('Invalid storage key length')
  const encapsulated = xwing.encapsulate(fromBase64Url(recipient.storagePublicKey))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const header = { v: STORAGE_PROTOCOL as typeof STORAGE_PROTOCOL, alg: 'XWING-HKDF-SHA384-A256GCM' as const, from: owner, to: recipient.publicKey,
    owner, keyId, kem: toBase64Url(encapsulated.cipherText), iv: toBase64Url(iv) }
  const key = await wrappingKey(encapsulated.sharedSecret, owner, keyId, owner, recipient.publicKey)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text(canonical(header)) }, key, bytes(folderKey))
  const { owner: _, ...grant } = header
  return { ...grant, ciphertext: toBase64Url(new Uint8Array(encrypted)) }
}
export async function unwrapStorageKey(wrapped: StorageGrant, owner: string, identity: Pick<StorageIdentity, 'publicKey' | 'storageKey'>) {
  if (wrapped.v !== STORAGE_PROTOCOL || wrapped.to !== identity.publicKey || wrapped.from !== owner || wrapped.alg !== 'XWING-HKDF-SHA384-A256GCM') throw new Error('Invalid storage grant')
  const { ciphertext, ...header } = wrapped
  const iv = fromBase64Url(wrapped.iv)
  const encrypted = fromBase64Url(ciphertext)
  if (iv.length !== 12 || encrypted.length !== 48) throw new Error('Invalid storage grant')
  const shared = xwing.decapsulate(fromBase64Url(wrapped.kem), identity.storageKey)
  const key = await wrappingKey(shared, owner, wrapped.keyId, wrapped.from, wrapped.to)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: text(canonical({ ...header, owner })) }, key, bytes(encrypted))
  if (plain.byteLength !== 32) throw new Error('Invalid storage key length')
  return new Uint8Array(plain)
}
