import { generateKeypair, publicKeyFromPrivateKey, signMLDSA65, verifyMLDSA65 } from '../device/crypto.ts'
import { fromBase64Url, toBase64Url } from '../device/encoding.ts'
import { wrapStorageKey, unwrapStorageKey, type StorageIdentity, type StorageReader } from './key-wrap.ts'
import { signIdentity } from '../device/session.ts'
import { AccessDocument, AccessDocumentUnsigned, AccessKey, DATA_ENCRYPTION_MAGIC, STORAGE_PROTOCOL, EncryptedObjectHeader, MediaManifest, WrappedAccessKey } from './schema.ts'

export type UnwrapKey = (document: AccessDocument, keyId: string) => Promise<Uint8Array>

export { generateKeypair, publicKeyFromPrivateKey }

const FOLDER_KEY_BYTES = 32
const IV_BYTES = 12
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const DATA_ENCRYPTION_MAGIC_BYTES = textEncoder.encode(DATA_ENCRYPTION_MAGIC)

const arrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
    ? bytes.buffer
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
const cryptoBytes = (data: Uint8Array | string) => arrayBuffer(typeof data === 'string' ? textEncoder.encode(data) : data)

export const canonicalJSON = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, val]) => val !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, val]) => `${JSON.stringify(key)}:${canonicalJSON(val)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export const sha256Bytes = async (data: Uint8Array | string) => {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', cryptoBytes(data)))
}

export const sha256Base64Url = async (data: Uint8Array | string) => toBase64Url(await sha256Bytes(data))

export const randomBase64Url = (bytes = 18) => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))

export const generateFolderKey = () => crypto.getRandomValues(new Uint8Array(FOLDER_KEY_BYTES))

export const generateAccessKeyId = () => `k_${randomBase64Url(18)}`

const signedBytes = (value: unknown) => textEncoder.encode(canonicalJSON(value))

export const signCanonical = async (value: unknown, privateKey: string) => toBase64Url(await signMLDSA65(signedBytes(value), privateKey))

export const verifyCanonical = async (value: unknown, signature: string, publicKey: string, signingKey: string) => {
  try {
    return await verifyMLDSA65(fromBase64Url(signature), signedBytes(value), publicKey, signingKey)
  } catch {
    return false
  }
}

const uniqueReaders = (readers: StorageReader[]) => [...new Map(readers.map((reader) => [reader.publicKey, reader])).values()]
const unique = (values: string[]) => [...new Set(values)]
export const wrapFolderKey = async ({ folderKey, owner, keyId, to }: { folderKey: Uint8Array; owner: string; keyId: string; to: StorageReader }) => wrapStorageKey(folderKey, owner, keyId, to)
export const unwrapFolderKey = async ({ wrapped, owner, identity }: { wrapped: WrappedAccessKey; owner: string; identity: StorageIdentity }) => unwrapStorageKey(wrapped, owner, identity)
const signStorage = async (value: unknown, identity: StorageIdentity) => toBase64Url(await signIdentity(identity, signedBytes(value)))

const signAccessDocument = async (unsigned: Omit<AccessDocumentUnsigned, 'signingKey'>, identity: StorageIdentity): Promise<AccessDocument> => ({
  ...unsigned,
  signingKey: identity.signingPublicKey,
  signature: await signStorage({ ...unsigned, signingKey: identity.signingPublicKey }, identity),
})

const verifiedAccessSignatures = new Map<string, string>()
const verifiedManifestSignatures = new Map<string, string>()

const verifyCanonicalCached = async (cache: Map<string, string>, maxEntries: number, value: unknown, signature: string, publicKey: string, signingKey: string) => {
  const canonical = canonicalJSON(value)
  const expected = `${publicKey}\0${signingKey}\0${canonical}`
  if (cache.get(signature) === expected) return true
  try {
    const valid = await verifyMLDSA65(fromBase64Url(signature), textEncoder.encode(canonical), publicKey, signingKey)
    if (valid) {
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value!)
      cache.set(signature, expected)
    }
    return valid
  } catch {
    return false
  }
}

export const verifyAccessDocument = async (document: AccessDocument) => {
  const parsed = AccessDocument.safeParse(document)
  if (!parsed.success) return false

  const { signature, ...unsigned } = parsed.data
  if (!(await verifyCanonicalCached(verifiedAccessSignatures, 128, unsigned, signature, parsed.data.owner, unsigned.signingKey))) return false
  if (!parsed.data.keys.some((key) => key.id === parsed.data.activeKey)) return false
  if (parsed.data.authorizedApps?.some((app) => !accessAllowsReader(parsed.data, app))) return false

  const keyIds = new Set<string>()

  for (const key of parsed.data.keys) {
    if (keyIds.has(key.id)) return false
    keyIds.add(key.id)
    const recipients = new Set<string>()
    for (const grant of key.grants) {
      if (grant.from !== parsed.data.owner || grant.keyId !== key.id) return false
      if (recipients.has(grant.to)) return false
      recipients.add(grant.to)
    }
    if (!recipients.has(parsed.data.owner)) return false
  }

  return true
}

export const verifyMediaManifest = async (manifest: MediaManifest) => {
  const parsed = MediaManifest.safeParse(manifest)
  if (!parsed.success) return false
  const { signature, ...unsigned } = parsed.data
  if (!(await verifyCanonicalCached(verifiedManifestSignatures, 256, unsigned, signature, unsigned.owner, unsigned.signingKey))) return false
  if (unsigned.fragments[0].kind !== 'init' || unsigned.fragments.slice(1).some((fragment) => fragment.kind !== 'media')) return false
  if (unsigned.contentType !== `video/mp4; codecs="${unsigned.codec}"`) return false
  let offset = 65536
  let mediaEndMs = 0
  for (const fragment of unsigned.fragments) {
    if (fragment.offset !== offset) return false
    offset += fragment.length
    if (fragment.kind === 'media') {
      if (fragment.timeMs + 1 < mediaEndMs) return false
      mediaEndMs = fragment.timeMs + fragment.durationMs
    }
  }
  return offset === unsigned.storedLength && mediaEndMs <= 90_000
}

export const deriveCencKey = async ({ manifest, access, unwrapKey }: { manifest: MediaManifest; access: AccessDocument; unwrapKey: UnwrapKey }) => {
  if (!(await verifyMediaManifest(manifest))) throw new Error('invalid signed media manifest')
  if (manifest.alg !== 'CENC-A256CTR') throw new Error('media is not encrypted')
  if (manifest.owner !== access.owner) throw new Error('media owner does not match access document')
  const folderKey = await unwrapKey(access, manifest.keyId)
  const imported = await crypto.subtle.importKey('raw', cryptoBytes(folderKey), 'HKDF', false, ['deriveBits'])
  const key = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: cryptoBytes(`asius-data-cenc-v2:${manifest.owner}:${manifest.keyId}`),
        info: cryptoBytes(manifest.path),
      },
      imported,
      256,
    ),
  )
  const kid = (await sha256Bytes(`asius-data-cenc-kid-v1:${manifest.owner}:${manifest.keyId}:${manifest.path}`)).slice(0, 16)
  if (toBase64Url(kid) !== manifest.kid) throw new Error('media key identifier does not match its signed derivation')
  return { key, kid }
}

export const accessReaders = (document: AccessDocument) => unique(document.keys.flatMap((key) => key.grants.map((grant) => grant.to)))

export const accessAllowsReader = (document: AccessDocument, reader: string) => document.owner === reader || accessReaders(document).includes(reader)

export const accessAllowsPublication = (document: AccessDocument, identity: string) => document.owner === identity || !!document.authorizedApps?.includes(identity)

export const createAccessDocument = async ({
  identity,
  readers = [],
  authorizedApps = [],
  folderKey = generateFolderKey(),
  keyId = generateAccessKeyId(),
  version = 1,
  now = Date.now(),
}: {
  identity: StorageIdentity
  readers?: StorageReader[]
  authorizedApps?: string[]
  folderKey?: Uint8Array
  keyId?: string
  version?: number
  now?: number
}) => {
  const owner = identity.publicKey
  if (!owner) throw new Error('invalid private key')

  const recipients = uniqueReaders([identity, ...readers])
  const key: AccessKey = {
    id: keyId,
    createdAt: now,
    grants: await Promise.all(recipients.map((to) => wrapFolderKey({ folderKey, owner, keyId, to }))),
  }

  return signAccessDocument(
    {
      v: STORAGE_PROTOCOL,
      owner,
      version,
      updatedAt: now,
      activeKey: keyId,
      authorizedApps: unique(authorizedApps),
      keys: [key],
    },
    identity,
  )
}

export const updateAccessReaders = async ({
  identity,
  document,
  readers,
  authorizedApps = document.authorizedApps?.filter((app) => readers.some((reader) => reader.publicKey === app)) ?? [],
  rotateActiveKey = false,
  now = Date.now(),
}: {
  identity: StorageIdentity
  document: AccessDocument
  readers: StorageReader[]
  authorizedApps?: string[]
  rotateActiveKey?: boolean
  now?: number
}) => {
  if (!(await verifyAccessDocument(document))) throw new Error('invalid access document')

  const owner = identity.publicKey
  if (!owner || owner !== document.owner) throw new Error('only the owner can update access')

  const recipients = uniqueReaders([identity, ...readers])
  const keys = await Promise.all(
    document.keys.map(async (key) => {
      const ownerGrant = key.grants.find((grant) => grant.to === owner)
      if (!ownerGrant) throw new Error(`missing owner grant for key ${key.id}`)
      const folderKey = await unwrapFolderKey({ wrapped: ownerGrant, owner, identity })

      return {
        ...key,
        grants: await Promise.all(recipients.map((to) => wrapFolderKey({ folderKey, owner, keyId: key.id, to }))),
      }
    }),
  )

  let activeKey = document.activeKey
  if (rotateActiveKey) {
    activeKey = generateAccessKeyId()
    const folderKey = generateFolderKey()
    keys.push({
      id: activeKey,
      createdAt: now,
      grants: await Promise.all(recipients.map((to) => wrapFolderKey({ folderKey, owner, keyId: activeKey, to }))),
    })
  }

  return signAccessDocument(
    {
      v: STORAGE_PROTOCOL,
      owner,
      version: document.version + 1,
      updatedAt: now,
      activeKey,
      authorizedApps: unique(authorizedApps),
      keys,
    },
    identity,
  )
}

export const unwrapAccessKey = async ({ document, identity, keyId = document.activeKey }: { document: AccessDocument; identity: StorageIdentity; keyId?: string }) => {
  if (!(await verifyAccessDocument(document))) throw new Error('invalid access document')

  const self = identity.publicKey
  if (!self) throw new Error('invalid private key')

  const key = document.keys.find((entry) => entry.id === keyId)
  const grant = key?.grants.find((entry) => entry.to === self)
  if (!key || !grant) throw new Error(`no access grant for key ${keyId}`)

  return unwrapFolderKey({ wrapped: grant, owner: document.owner, identity })
}

const deriveObjectKey = async (folderKey: Uint8Array, owner: string, keyId: string, path: string) => {
  const imported = await crypto.subtle.importKey('raw', cryptoBytes(folderKey), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: cryptoBytes(`asius-data-object-v1:${owner}:${keyId}`),
      info: cryptoBytes(path),
    },
    imported,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const concatBytes = (...parts: Uint8Array[]) => {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const encodeEncryptedObject = (header: EncryptedObjectHeader, ciphertext: Uint8Array) => {
  const headerBytes = textEncoder.encode(JSON.stringify(header))
  const length = new Uint8Array(4)
  new DataView(length.buffer).setUint32(0, headerBytes.length)

  return concatBytes(DATA_ENCRYPTION_MAGIC_BYTES, length, headerBytes, ciphertext)
}

export const decodeEncryptedObject = (bytes: Uint8Array) => {
  const magic = DATA_ENCRYPTION_MAGIC_BYTES
  if (bytes.length < magic.length + 4) throw new Error('encrypted object is too short')

  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) throw new Error('invalid encrypted object magic')
  }

  const headerLength = new DataView(bytes.buffer, bytes.byteOffset + magic.length, 4).getUint32(0)
  const headerStart = magic.length + 4
  const headerEnd = headerStart + headerLength
  if (headerEnd > bytes.length) throw new Error('invalid encrypted object header length')

  const header = EncryptedObjectHeader.parse(JSON.parse(textDecoder.decode(bytes.subarray(headerStart, headerEnd))))
  const ciphertext = bytes.subarray(headerEnd)

  return { header, ciphertext }
}

export const encryptObjectBytes = async ({ owner, path, plaintext, access, unwrapKey, keyId = access.activeKey }: { owner: string; path: string; plaintext: Uint8Array; access: AccessDocument; unwrapKey: UnwrapKey; keyId?: string }) => {
  if (access.owner !== owner) throw new Error('access document owner does not match object owner')

  const folderKey = await unwrapKey(access, keyId)
  return encryptObjectBytesWithFolderKey({ owner, path, plaintext, folderKey, keyId })
}

const encryptObjectBytesWithFolderKey = async ({ owner, path, plaintext, folderKey, keyId }: { owner: string; path: string; plaintext: Uint8Array; folderKey: Uint8Array; keyId: string }) => {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const header: EncryptedObjectHeader = {
    v: STORAGE_PROTOCOL,
    alg: 'HKDF-SHA256-A256GCM',
    owner,
    path,
    keyId,
    iv: toBase64Url(iv),
    plaintextLength: plaintext.length,
  }
  const key = await deriveObjectKey(folderKey, owner, keyId, path)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: cryptoBytes(iv), additionalData: cryptoBytes(signedBytes(header)) }, key, cryptoBytes(plaintext)))

  return encodeEncryptedObject(header, ciphertext)
}

export const decryptObjectBytes = async ({ encrypted, access, unwrapKey }: { encrypted: Uint8Array; access: AccessDocument; unwrapKey: UnwrapKey }) => {
  const { header, ciphertext } = decodeEncryptedObject(encrypted)
  if (header.owner !== access.owner) throw new Error('encrypted object owner does not match access document')

  const folderKey = await unwrapKey(access, header.keyId)
  const plaintext = await decryptObjectCiphertext({ header, ciphertext, folderKey })

  return { header, plaintext }
}

const decryptObjectCiphertext = async ({ header, ciphertext, folderKey }: { header: EncryptedObjectHeader; ciphertext: Uint8Array; folderKey: Uint8Array }) => {
  const key = await deriveObjectKey(folderKey, header.owner, header.keyId, header.path)
  const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: cryptoBytes(fromBase64Url(header.iv)), additionalData: cryptoBytes(signedBytes(header)) }, key, ciphertext as Uint8Array<ArrayBuffer>))

  if (plaintext.length !== header.plaintextLength) throw new Error('decrypted object length mismatch')
  return plaintext
}
