import { expect, test } from 'bun:test'
import { createIdentity, SecureSession } from './session.ts'
import { fromBase64Url, toBase64Url } from './crypto.ts'

async function pair() {
  const a = new SecureSession(await createIdentity(), 'web')
  const b = new SecureSession(await createIdentity(), 'web')
  const hello = await a.begin(b.identity.publicKey)
  const reply = (await b.receive(hello)).reply!
  await a.receive(reply)
  return { a, b, hello, reply }
}

test('session authenticates both identities, directions and replay counters without time', async () => {
  const { a, b } = await pair()
  const packet = await a.encrypt(b.identity.publicKey, 'first command')
  expect((await b.receive(packet)).text).toBe('first command')
  await expect(b.receive(packet)).rejects.toThrow()
  expect((await a.receive(await b.encrypt(a.identity.publicKey, 'response'))).text).toBe('response')
  await expect(a.receive(packet)).rejects.toThrow()
  const next = await a.encrypt(b.identity.publicKey, 'next')
  await expect(b.receive({ ...next, n: 100 })).rejects.toThrow()
  expect((await b.receive(next)).text).toBe('next')
})

test('reconnect and replayed handshakes cannot revive old commands', async () => {
  const { a, b, hello, reply } = await pair()
  const packet = await a.encrypt(b.identity.publicKey, 'old command')
  b.clear()
  await expect(b.receive(packet)).rejects.toThrow()
  const replacement = (await b.receive(hello)).reply!
  expect(replacement.nonce).not.toBe(reply.nonce)
  await expect(b.receive(packet)).rejects.toThrow()
  a.clear()
  await expect(a.receive(reply)).rejects.toThrow()
})

test('transport context and handshake signatures cannot be substituted', async () => {
  const { a, b, hello } = await pair()
  await expect(b.receive({ ...hello, v: 6 })).rejects.toThrow()
  for (const offset of [0, 1184]) {
    const kem = fromBase64Url(String(hello.kem))
    kem[offset] ^= 1
    await expect(b.receive({ ...hello, kem: toBase64Url(kem) })).rejects.toThrow()
  }
  await expect(b.receive({ ...hello, nonce: hello.kem })).rejects.toThrow()
  const ble = new SecureSession(b.identity, 'bluetooth')
  await expect(ble.receive(hello)).rejects.toThrow()
  await expect(b.receive({ ...hello, transport: 'bluetooth' })).rejects.toThrow()
  expect(a.identity.signingPublicKey).not.toBe(b.identity.signingPublicKey)
  expect(a.identity.signingKey).not.toEqual(b.identity.signingKey)
})

test('concurrent sends reserve distinct counters', async () => {
  const { a, b } = await pair()
  const packets = await Promise.all(Array.from({ length: 20 }, (_, i) => a.encrypt(b.identity.publicKey, String(i))))
  expect(new Set(packets.map((p) => p.n)).size).toBe(20)
  for (const packet of packets) expect((await b.receive(packet)).text).toBe(String(Number(packet.n) - 1))
})

test('expired session keys cannot send or receive and a fresh handshake restores use', async () => {
  let now = 100_000
  const a = new SecureSession(await createIdentity(), 'web', () => now)
  const b = new SecureSession(await createIdentity(), 'web', () => now)
  await a.receive((await b.receive(await a.begin(b.identity.publicKey))).reply!)
  await b.receive(await a.encrypt(b.identity.publicKey, 'confirm'))
  const delayed = await a.encrypt(b.identity.publicKey, 'delayed')
  now += 86_400_000
  expect(a.ready(b.identity.publicKey)).toBe(false)
  await expect(a.encrypt(b.identity.publicKey, 'expired')).rejects.toThrow()
  await expect(b.receive(delayed)).rejects.toThrow()
  await a.receive((await b.receive(await a.begin(b.identity.publicKey))).reply!)
  expect((await b.receive(await a.encrypt(b.identity.publicKey, 'fresh'))).text).toBe('fresh')
})
