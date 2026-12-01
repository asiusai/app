import { describe, expect, test } from 'bun:test'
import { Address } from '../helpers.ts'
import { fromBase64Url, base58ToBytes, bytesToBase58, decodeJWT, generateKeypair, publicKeyFromPrivateKey, signJWT, verifyJWT } from '../crypto.ts'

import fixture from '../../../native/android/fixtures/protocol.json'

describe('athena crypto', () => {
  test('generates a 64-byte root and a 44-character fingerprint', async () => {
    const keys = await generateKeypair()

    expect(Address.safeParse(keys.publicKey).success).toBe(true)
    expect(fromBase64Url(keys.privateKey)).toHaveLength(64)
    expect(await publicKeyFromPrivateKey(keys.privateKey)).toBe(keys.publicKey)
  })

  test('keeps deterministic key encoding stable', async () => {
    expect(await publicKeyFromPrivateKey(fixture.privateKey)).toBe(fixture.publicKey)
  })

  test('roundtrips base58 encoded key bytes', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32))

    expect(base58ToBytes(bytesToBase58(bytes))).toEqual(bytes)
  })

  test('rejects invalid base58 addresses', () => {
    expect(Address.safeParse('1'.repeat(43)).success).toBe(false)
    expect(Address.safeParse('0'.repeat(44)).success).toBe(false)
    expect(Address.safeParse('z'.repeat(44)).success).toBe(false)
  })

  test('signs, decodes, and verifies identity JWTs', async () => {
    const keys = await generateKeypair()
    const token = await signJWT({ identity: keys.publicKey }, keys.privateKey)

    expect(token).toBeString()
    expect(decodeJWT(token!)).toMatchObject({ identity: keys.publicKey })
    expect(await verifyJWT(token!, keys.publicKey)).toMatchObject({ identity: keys.publicKey })
  })

  test('rejects a token with a substituted public key', async () => {
    const keys = await generateKeypair(), other = await generateKeypair()
    const token = await signJWT({ identity: keys.publicKey }, keys.privateKey)
    const foreign = await signJWT({ identity: keys.publicKey }, other.privateKey)
    expect(await verifyJWT(foreign!, keys.publicKey)).toBeUndefined()
    expect(await verifyJWT(token!, keys.publicKey)).toBeDefined()
  })

  test('rejects malformed JWTs', async () => {
    const keys = await generateKeypair()

    expect(decodeJWT('not-a-token')).toBeUndefined()
    expect(await verifyJWT('not.a.jwt', keys.publicKey)).toBeUndefined()
  })

  test('rejects JWTs signed by a different key or outside their validity window', async () => {
    const signer = await generateKeypair()
    const other = await generateKeypair()
    const validToken = await signJWT({ identity: signer.publicKey }, signer.privateKey)
    const expiredToken = await signJWT({ identity: signer.publicKey }, signer.privateKey, -31)
    const futureToken = await signJWT({ identity: signer.publicKey }, signer.privateKey, { notBeforeOffsetSeconds: 31 })

    expect(await verifyJWT(validToken!, other.publicKey)).toBeUndefined()
    expect(await verifyJWT(expiredToken!, signer.publicKey)).toBeUndefined()
    expect(await verifyJWT(futureToken!, signer.publicKey)).toBeUndefined()
  })
})
