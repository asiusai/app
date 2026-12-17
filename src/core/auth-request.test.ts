import { expect, test } from 'bun:test'
import { RequestClaims } from '@asiusai/api/schema'
import { serviceUrl, webAuthorization } from './auth-request'
import { createIdentity } from '../device/session'
import { fromBase64Url } from '../device/crypto'
import { sha256Base64Url, verifyCanonical } from '../storage/crypto'
import type { AuthService } from './types'

test('device storage overrides stay on secure storage origins', () => {
  expect(serviceUrl('storage', '/v1/owner/recordings', 'GET', 'https://owner.example/').href).toBe('https://owner.example/v1/owner/recordings')
  expect(() => serviceUrl('storage', '/v1/owner/recordings', 'GET', 'http://owner.example')).toThrow('https')
  expect(() => serviceUrl('storage', '//other.example/v1/recordings', 'GET', 'https://owner.example')).toThrow('path')
  expect(() => serviceUrl('storage', '/v1/owner/./recordings', 'GET', 'https://owner.example')).toThrow('Noncanonical')
  expect(() => serviceUrl('storage', '/v1/owner/../recordings', 'GET', 'https://owner.example')).toThrow('Noncanonical')
  expect(() => serviceUrl('storage', '/v1/owner/%2e%2e/recordings', 'GET', 'https://owner.example')).toThrow('Noncanonical')
  expect(() => serviceUrl('storage', '/v1/owner/%2e/recordings', 'GET', 'https://owner.example')).toThrow('Noncanonical')
  expect(() => serviceUrl('navigation', '/v1/nav/search', 'GET', 'https://owner.example')).toThrow('Only storage')
})

test('browser cannot issue TURN proofs directly', async () => {
  const identity = await createIdentity(new Uint8Array(64).fill(7))
  await expect(webAuthorization(identity, 'turn' as AuthService, '/v1/turn/credentials', { method: 'POST' })).rejects.toThrow('Unsupported service')
})

test('browser storage requests match the Asius request signature contract and bind the request', async () => {
  const identity = await createIdentity(new Uint8Array(64).fill(7))
  const path = `/v1/${identity.publicKey}/recordings?limit=1`
  const body = '{"request":"test"}'
  const authorization = await webAuthorization(identity, 'storage', path, { method: 'POST', body })
  expect(authorization.startsWith('Asius ')).toBe(true)
  const { signature, ...unsigned } = JSON.parse(new TextDecoder().decode(fromBase64Url(authorization.slice(6))))
  const proof = RequestClaims.parse(unsigned)
  expect(proof.method).toBe('POST')
  expect(proof.path).toBe(path)
  expect(proof.bodyHash).toBe(await sha256Base64Url(body))
  expect(await verifyCanonical(proof, signature, identity.publicKey, proof.signingKey)).toBe(true)
  expect(await verifyCanonical({ ...proof, path: path + '0' }, signature, identity.publicKey, proof.signingKey)).toBe(false)
})
