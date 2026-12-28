import { expect, test } from 'bun:test'
import { generateAgentKey, MCP_TOKEN_PREFIX } from './agent-token.ts'
import { togglePermission } from './access-roles.tsx'
import { fromBase64Url } from './device/helpers.ts'
import { createStorageIdentity } from './storage/key-wrap.ts'

test('generateAgentKey builds a valid self-contained MCP token matching the derived identity', async () => {
  const device = '11111111111111111111111111111111111111111111'
  const generated = await generateAgentKey(device, { apiHost: 'https://api.example.com/', storageHost: 'https://storage.example.com/' })
  expect(generated.token.startsWith(MCP_TOKEN_PREFIX)).toBe(true)
  const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(generated.token.slice(MCP_TOKEN_PREFIX.length))))
  expect(decoded).toEqual({
    v: 1,
    s: generated.seed,
    d: device,
    a: 'https://api.example.com',
    t: 'https://storage.example.com',
  })
  const seedBytes = fromBase64Url(generated.seed)
  expect(seedBytes.length).toBe(64)
  const derived = await createStorageIdentity(seedBytes)
  expect(derived.publicKey).toBe(generated.publicKey)
  expect(derived.storagePublicKey).toBe(generated.storagePublicKey)
})

test('togglePermission sets all permissions on Full control, locks sub-toggles while enabled, and refuses empty permissions', () => {
  expect(togglePermission({ storage: false, read: true, write: false }, 'write', true)).toEqual({ storage: true, read: true, write: true })
  expect(togglePermission({ storage: true, read: false, write: false }, 'write', true)).toEqual({ storage: true, read: true, write: true })
  expect(togglePermission({ storage: true, read: true, write: true }, 'storage', false)).toBeUndefined()
  expect(togglePermission({ storage: true, read: true, write: true }, 'read', false)).toBeUndefined()
  expect(togglePermission({ storage: true, read: true, write: true }, 'write', false)).toEqual({ storage: true, read: true, write: false })
  expect(togglePermission({ storage: true, read: false, write: false }, 'storage', false)).toBeUndefined()
  expect(togglePermission({ storage: false, read: true, write: false }, 'read', false)).toBeUndefined()
})
