/** Disposable public test seeds. Never use these identities outside tests. */
import { toBase64Url } from '../src/device/crypto.ts'
import { createStorageIdentity } from '../src/storage/key-wrap.ts'
import { createAccessDocument } from '../src/storage/crypto.ts'
import { signIdentity } from '../src/device/session.ts'
import { encodeBleFrames } from '../src/bluetooth-framing.ts'

const root = Uint8Array.from({ length: 64 }, (_, i) => i)
const recipientRoot = Uint8Array.from({ length: 64 }, (_, i) => i + 64)
const identity = await createStorageIdentity(root),
  recipient = await createStorageIdentity(recipientRoot)
const plaintext = JSON.stringify({ jsonrpc: '2.0', id: 'fixture-1', method: 'echo', params: { s: 'Tere / Eesti 🌍' } })
const frames = encodeBleFrames(new TextEncoder().encode(plaintext), 20, 1234).map((frame) => Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString('hex'))
const save = (name: string, value: unknown) => Bun.write(new URL(`../native/android/fixtures/${name}.json`, import.meta.url), JSON.stringify(value, null, 2) + '\n')
await save('protocol', {
  privateKey: toBase64Url(root),
  publicKey: identity.publicKey,
  signingPublicKey: identity.signingPublicKey,
  recipientPrivateKey: toBase64Url(recipientRoot),
  recipientPublicKey: recipient.publicKey,
  plaintext,
  signature: toBase64Url(await signIdentity(identity, new TextEncoder().encode(plaintext))),
  frames,
})
const contentKey = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const document = await createAccessDocument({ identity, readers: [recipient], folderKey: contentKey, keyId: 'interop-key', now: 1700000000000 })
await save('recording', { root: toBase64Url(recipientRoot), recipient: recipient.publicKey, storagePublicKey: recipient.storagePublicKey, contentKey: toBase64Url(contentKey), document })
