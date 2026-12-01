import { expect, test } from 'bun:test'
import { identityFromPublic, ml_dsa65, xwing, recordingKeyFromRoot, signingKeyFromRoot, verifyPqSignature } from './pqc.ts'
import vectors from '../../native/android/fixtures/xwing.json'

test('X-Wing matches the upstream key generation, encapsulation and decapsulation vectors', () => {
  const hex = (value: string) => Uint8Array.from(Buffer.from(value, 'hex'))
  for (const vector of vectors) {
    const key = xwing.keygen(hex(vector.seed))
    expect(key.publicKey).toEqual(hex(vector.pk))
    const result = xwing.encapsulate(key.publicKey, hex(vector.eseed))
    expect(result.cipherText).toEqual(hex(vector.ct))
    expect(result.sharedSecret).toEqual(hex(vector.ss))
    expect(xwing.decapsulate(hex(vector.ct), key.secretKey)).toEqual(hex(vector.ss))
    for (const offset of [0, 1088]) {
      const changed = hex(vector.ct); changed[offset] ^= 1
      expect(xwing.decapsulate(changed, key.secretKey)).not.toEqual(hex(vector.ss))
    }
    expect(() => xwing.decapsulate(hex(vector.ct).subarray(1), key.secretKey)).toThrow()
    const lowOrderCiphertext = hex(vector.ct); lowOrderCiphertext.fill(0, 1088)
    expect(() => xwing.decapsulate(lowOrderCiphertext, key.secretKey)).toThrow()
    const lowOrderPublic = key.publicKey.slice(); lowOrderPublic.fill(0, 1184)
    expect(() => xwing.encapsulate(lowOrderPublic)).toThrow()
    const invalidPqPublic = key.publicKey.slice(); invalidPqPublic.fill(255, 0, 1152)
    expect(() => xwing.encapsulate(invalidPqPublic)).toThrow()
  }
})

test('one root restores both keys and binds signatures to the expected identity', () => {
  const root = crypto.getRandomValues(new Uint8Array(64))
  const signing = signingKeyFromRoot(root)
  const recording = recordingKeyFromRoot(root)
  expect(signingKeyFromRoot(root).publicKey).toEqual(signing.publicKey)
  expect(recordingKeyFromRoot(root).publicKey).toEqual(recording.publicKey)
  const identity = identityFromPublic(signing.publicKey)
  expect(identity).toHaveLength(44)
  const message = new TextEncoder().encode('Asius PQ identity test')
  const signature = ml_dsa65.sign(message, signing.secretKey)
  expect(verifyPqSignature(identity, signing.publicKey, signature, message)).toBe(true)
  const other = signingKeyFromRoot(crypto.getRandomValues(new Uint8Array(64)))
  expect(verifyPqSignature(identityFromPublic(other.publicKey), signing.publicKey, signature, message)).toBe(false)
  expect(verifyPqSignature(identity, other.publicKey, signature, message)).toBe(false)
  signature[0] ^= 1
  expect(verifyPqSignature(identity, signing.publicKey, signature, message)).toBe(false)
  const encapsulated = xwing.encapsulate(recording.publicKey)
  expect(xwing.decapsulate(encapsulated.cipherText, recordingKeyFromRoot(root).secretKey)).toEqual(encapsulated.sharedSecret)
  expect(() => signingKeyFromRoot(root.subarray(0, 32))).toThrow('64-byte')
})
