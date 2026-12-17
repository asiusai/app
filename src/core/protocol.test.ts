import { expect, test } from 'bun:test'
import fixture from '../../native/android/fixtures/protocol.json'
import { fromBase64Url, publicKeyFromPrivateKey, verifyMLDSA65 } from '../device/crypto.ts'
import recording from '../../native/android/fixtures/recording.json'
import deviceRecording from '../../native/android/fixtures/recording-device.json'
import { createStorageIdentity, unwrapStorageKey } from '../storage/key-wrap.ts'
import { encodeBleFrames } from '../bluetooth-framing.ts'

test('the browser and Kotlin use the same identity and Bluetooth framing', async () => {
  expect(await publicKeyFromPrivateKey(fixture.privateKey)).toBe(fixture.publicKey)
  expect(await publicKeyFromPrivateKey(fixture.recipientPrivateKey)).toBe(fixture.recipientPublicKey)
  expect(fromBase64Url(fixture.privateKey)).toHaveLength(64)
  expect(await verifyMLDSA65(fromBase64Url(fixture.signature), new TextEncoder().encode(fixture.plaintext), fixture.publicKey, fixture.signingPublicKey)).toBe(true)
  const frames = encodeBleFrames(new TextEncoder().encode(fixture.plaintext), 20, 1234).map((frame) => Array.from(new Uint8Array(frame.buffer), (byte) => byte.toString(16).padStart(2, '0')).join(''))
  expect(frames).toEqual(fixture.frames)
})

for (const [source, envelope] of [
  ['TypeScript', recording],
  ['Python', deviceRecording],
] as const) {
  test(`protected recording keys decrypt the ${source} envelope`, async () => {
    const recording = envelope
    const identity = await createStorageIdentity(fromBase64Url(recording.root))
    const grant = recording.document.keys[0].grants.find((g) => g.to === recording.recipient) as Parameters<typeof unwrapStorageKey>[0]
    const key = await unwrapStorageKey(grant, recording.document.owner, identity)
    expect(key).toEqual(fromBase64Url(recording.contentKey))
    expect(identity.storagePublicKey).toBe(recording.storagePublicKey)
    await expect(unwrapStorageKey({ ...grant, iv: 'AA' }, recording.document.owner, identity)).rejects.toThrow('Invalid storage grant')
    await expect(unwrapStorageKey({ ...grant, ciphertext: 'AA' }, recording.document.owner, identity)).rejects.toThrow('Invalid storage grant')
  })
}
