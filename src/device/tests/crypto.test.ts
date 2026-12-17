import { describe, expect, test } from 'bun:test'
import { Address } from '../helpers.ts'
import { fromBase64Url, base58ToBytes, bytesToBase58, decodeJWT, generateKeypair, publicKeyFromPrivateKey } from '../crypto.ts'
import { createIdentity, signIdentityToken, verifyPairingInvitation } from '../session.ts'

import fixture from '../../../native/android/fixtures/protocol.json'

describe('device crypto', () => {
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

  test('verifies signed pairing invitations and rejects malformed or foreign tokens', async () => {
    const device = await createIdentity()
    const other = await createIdentity()
    const jti = crypto.randomUUID()
    const token = await signIdentityToken(device, { type: 'pair', to: device.publicKey, jti }, 300)
    const foreign = await signIdentityToken(other, { type: 'pair', to: device.publicKey, jti }, 300)

    expect(decodeJWT(token)).toMatchObject({ type: 'pair', to: device.publicKey, jti })
    expect(await verifyPairingInvitation(token, device.publicKey)).toMatchObject({ type: 'pair', to: device.publicKey, jti })
    expect(await verifyPairingInvitation(foreign, device.publicKey)).toBeUndefined()
    expect(await verifyPairingInvitation(token, other.publicKey)).toBeUndefined()
    expect(decodeJWT('not-a-token')).toBeUndefined()
    expect(await verifyPairingInvitation('not.a.jwt', device.publicKey)).toBeUndefined()
  })
})
