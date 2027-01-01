import { expect, test } from 'bun:test'
import { generateKeypair, sha256Base64Url, signCanonical } from './storage/crypto.ts'
import { signingPublicKeyFromPrivateKey } from './device/crypto.ts'
import type { MediaManifestUnsigned, RouteFile } from './storage/schema.ts'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'

async function recording() {
  const keys = await generateKeypair()
  const init = new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112])
  const media = new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101])
  const bytes = new Uint8Array([...new Uint8Array(65536), ...init, ...media])
  const unsigned: MediaManifestUnsigned = {
    v: 2,
    signingKey: signingPublicKeyFromPrivateKey(keys.privateKey),
    alg: 'CENC-A256CTR',
    owner: keys.publicKey,
    path: 'recordings/test/files/0/qcamera.mp4',
    keyId: 'test',
    kid: 'AAAAAAAAAAAAAAAAAAAAAA',
    codec: 'avc1.64001f',
    contentType: 'video/mp4; codecs="avc1.64001f"',
    startOffsetMs: 46000,
    plaintextLength: bytes.length,
    storedLength: bytes.length,
    checksumSha256: await sha256Base64Url(bytes),
    fragments: [
      { kind: 'init', offset: 65536, length: init.length, sha256: await sha256Base64Url(init) },
      { kind: 'media', offset: 65536 + init.length, length: media.length, sha256: await sha256Base64Url(media), timeMs: 0, durationMs: 1000 },
    ],
  }
  const file: RouteFile = { ...unsigned, name: 'qcamera.mp4', segment: 0, media: { ...unsigned, signature: await signCanonical(unsigned, keys.privateKey) } }
  const updateIndex = () => {
    const encoded = new TextEncoder().encode(JSON.stringify(file.media))
    bytes.fill(0, 0, 65536)
    new DataView(bytes.buffer).setUint32(0, 65536)
    bytes.set(new TextEncoder().encode('uuidASIUS-INDEX-V001'), 4)
    new DataView(bytes.buffer).setUint32(24, encoded.length)
    bytes.set(encoded, 28)
  }
  updateIndex()
  let downloads = 0,
    keyRequests = 0
  const client: RouteMediaClient = {
    async cencKey() {
      keyRequests++
      return { key: new Uint8Array(32), kid: new Uint8Array(16) }
    },
    async downloadRange({ offset, length }) {
      downloads++
      return { bytes: bytes.slice(offset, offset + length), download: { url: 'https://storage.invalid/test', method: 'GET', headers: {}, expiresAt: Date.now() + 60000, path: unsigned.path } }
    },
  }
  return { client, file, bytes, init, keys, updateIndex, calls: () => ({ downloads, keyRequests }) }
}

test('recorded playback verifies and reuses its signed initialization fragment', async () => {
  const fixture = await recording()
  const source = storageVideoFiles(fixture.client, fixture.file.media!.owner, [fixture.file])[0]
  const signal = new AbortController().signal
  const manifest = await source.manifest(signal)
  expect(manifest.contentType).toBe(fixture.file.media!.contentType)
  expect(manifest.startOffsetMs).toBe(46000)
  expect(await source.read(manifest.fragments[0], signal)).toEqual(fixture.init)
  expect(fixture.calls()).toEqual({ downloads: 2, keyRequests: 1 })
  await expect(source.read({ kind: 'media', offset: 1, length: 2 }, signal)).rejects.toThrow('missing from the signed recording manifest')
  expect(fixture.calls().downloads).toBe(2)
})

test('recorded playback rejects foreign, altered, and unsigned manifests before requesting keys', async () => {
  for (const change of ['owner', 'path', 'signature', 'timing']) {
    const fixture = await recording()
    const owner = fixture.file.media!.owner
    if (change === 'owner') fixture.file.media!.owner = (await generateKeypair()).publicKey
    if (change === 'path') fixture.file.path = 'routes/another--0/qcamera.mp4'
    if (change === 'signature') fixture.file.media!.codec = 'avc1.42001f'
    if (change === 'timing') fixture.file.media!.startOffsetMs = 0
    fixture.updateIndex()
    const source = storageVideoFiles(fixture.client, owner, [fixture.file])[0]
    await expect(source.manifest(new AbortController().signal)).rejects.toThrow('Invalid device signature')
    expect(fixture.calls()).toEqual({ downloads: 1, keyRequests: 0 })
  }
})

test('recorded playback rejects changed fragment bytes before MP4 decoding', async () => {
  const fixture = await recording()
  fixture.bytes[65536 + 7] ^= 1
  const source = storageVideoFiles(fixture.client, fixture.file.media!.owner, [fixture.file])[0]
  await expect(source.manifest(new AbortController().signal)).rejects.toThrow('Video fragment failed device signature verification')
})

test('loads the signed index from the MP4 without fetching the whole file', async () => {
  const fixture = await recording()
  const owner = fixture.file.media!.owner
  fixture.file.media = undefined
  const source = storageVideoFiles(fixture.client, owner, [fixture.file])[0]
  const manifest = await source.manifest(new AbortController().signal)
  expect(manifest.fragments[0].offset).toBe(65536)
  expect(fixture.calls()).toEqual({ downloads: 2, keyRequests: 1 })
})

test('reopening a replaced recording reads its new signed index without reusing the previous codec', async () => {
  const fixture = await recording()
  const original = fixture.file.media!
  const signal = new AbortController().signal
  expect((await storageVideoFiles(fixture.client, original.owner, [fixture.file])[0].manifest(signal)).codec).toBe(original.codec)

  const { signature: _signature, ...unsigned } = original
  const changed = { ...unsigned, codec: 'hvc1.1.6.L120.B0', contentType: 'video/mp4; codecs="hvc1.1.6.L120.B0"' }
  fixture.file.media = { ...changed, signature: await signCanonical(changed, fixture.keys.privateKey) }
  fixture.updateIndex()
  // Keep stale route-list metadata to reproduce a reopened, replaced file.
  fixture.file.media = original
  expect((await storageVideoFiles(fixture.client, original.owner, [fixture.file])[0].manifest(signal)).codec).toBe(changed.codec)
  expect(fixture.calls()).toEqual({ downloads: 4, keyRequests: 2 })
  expect(fixture.file.media).toBe(original)
})

test('aborting one manifest load does not abort a concurrent or follow-up load', async () => {
  const fixture = await recording()
  let releaseFirst!: () => void
  const firstBlocked = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let calls = 0
  const client: RouteMediaClient = {
    cencKey: fixture.client.cencKey,
    async downloadRange(args) {
      calls++
      if (calls === 1) await firstBlocked
      args.signal?.throwIfAborted()
      return fixture.client.downloadRange(args)
    },
  }
  const source = storageVideoFiles(client, fixture.file.media!.owner, [fixture.file])[0]
  const first = new AbortController()
  const second = new AbortController()
  const loadA = source.manifest(first.signal)
  const loadB = source.manifest(second.signal)
  first.abort(new DOMException('cancelled', 'AbortError'))
  releaseFirst()
  await expect(loadA).rejects.toThrow('cancelled')
  expect((await loadB).codec).toBe(fixture.file.media!.codec)
})
