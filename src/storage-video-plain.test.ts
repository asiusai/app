import { expect, test } from 'bun:test'
import { deriveCencKey, generateKeypair, sha256Base64Url, signCanonical, verifyMediaManifest } from './storage/crypto.ts'
import { signingPublicKeyFromPrivateKey } from './device/crypto.ts'
import type { MediaManifestUnsigned, RouteFile } from './storage/schema.ts'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'

// A plain recording keeps the signed index and fragment hashes. It has no CENC key ID or sample encryption.
async function plainRecording() {
  const keys = await generateKeypair()
  const init = new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112])
  const media = new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101])
  const bytes = new Uint8Array([...new Uint8Array(65536), ...init, ...media])
  const unsigned: MediaManifestUnsigned = {
    v: 2,
    signingKey: signingPublicKeyFromPrivateKey(keys.privateKey),
    alg: 'none',
    owner: keys.publicKey,
    path: 'routes/test--0/qcamera.mp4',
    codec: 'avc1.64001f',
    contentType: 'video/mp4; codecs="avc1.64001f"',
    plaintextLength: bytes.length,
    encryptedLength: bytes.length,
    checksumSha256: await sha256Base64Url(bytes),
    fragments: [
      { kind: 'init', offset: 65536, length: init.length, sha256: await sha256Base64Url(init) },
      { kind: 'media', offset: 65536 + init.length, length: media.length, sha256: await sha256Base64Url(media), timeMs: 0, durationMs: 1000 },
    ],
  }
  const manifest = { ...unsigned, signature: await signCanonical(unsigned, keys.privateKey) }
  const writeIndex = (value: unknown) => {
    const encoded = new TextEncoder().encode(JSON.stringify(value))
    bytes.fill(0, 0, 65536)
    new DataView(bytes.buffer).setUint32(0, 65536)
    bytes.set(new TextEncoder().encode('uuidASIUS-INDEX-V001'), 4)
    new DataView(bytes.buffer).setUint32(24, encoded.length)
    bytes.set(encoded, 28)
  }
  writeIndex(manifest)
  const file: RouteFile = {
    path: unsigned.path,
    name: 'qcamera.mp4',
    segment: 0,
    contentType: 'video/mp4',
    plaintextLength: bytes.length,
    encryptedLength: bytes.length,
    checksumSha256: unsigned.checksumSha256,
    registeredAt: 0,
    uploadedAt: 0,
    encryption: 'none',
  }
  let keyRequests = 0
  const client: RouteMediaClient = {
    async cencKey() {
      keyRequests++
      throw new Error('plain recordings have no key')
    },
    async downloadRange({ offset, length }) {
      return { bytes: bytes.slice(offset, offset + length), download: { url: 'https://storage.invalid/test', method: 'GET', headers: {}, expiresAt: Date.now() + 60000, object: { owner: unsigned.owner, path: unsigned.path, key: 'test' } } }
    },
  }
  return { client, file, bytes, init, media, manifest, writeIndex, keyRequests: () => keyRequests }
}

test('plain recordings verify the signed index and fragment hashes, then play without decryption', async () => {
  const fixture = await plainRecording()
  const signal = new AbortController().signal
  const source = storageVideoFiles(fixture.client, fixture.manifest.owner, [fixture.file])[0]
  const manifest = await source.manifest(signal)
  expect(manifest).toMatchObject({ alg: 'none' })
  expect(await source.read(manifest.fragments[0], signal)).toEqual(fixture.init)
  expect(await source.read(manifest.fragments[1], signal)).toEqual(fixture.media)
  expect(fixture.keyRequests()).toBe(0)
  await expect(deriveCencKey({ manifest: fixture.manifest, access: {} as never, unwrapKey: async () => new Uint8Array(32) })).rejects.toThrow('not encrypted')

  fixture.bytes[fixture.bytes.length - 1] ^= 1
  await expect(source.read(manifest.fragments[1], signal)).rejects.toThrow('signature verification')
})

test('the device signature binds the plain index mode, and listings cannot mix modes', async () => {
  const fixture = await plainRecording()
  const signal = new AbortController().signal
  expect(await verifyMediaManifest(fixture.manifest)).toBe(true)
  // Storage cannot turn a plain index into an encrypted one, or the reverse, without the device key.
  const encrypted = { ...fixture.manifest, alg: 'CENC-A256CTR' as const, keyId: 'test', kid: 'AAAAAAAAAAAAAAAAAAAAAA' }
  expect(await verifyMediaManifest(encrypted)).toBe(false)
  // An encrypted listing entry must not accept a plain index.
  await expect(storageVideoFiles(fixture.client, fixture.manifest.owner, [{ ...fixture.file, encryption: undefined }])[0].manifest(signal)).rejects.toThrow('encryption')
})
