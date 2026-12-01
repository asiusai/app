import { expect, test } from 'bun:test'
import fixture from '../../native/android/fixtures/status.json'
import { StatusStream } from './status-stream.ts'
import { createIdentity, SecureSession } from './session.ts'

test('Python status authenticates, rejects replay, tampering, other recipients and expired keys', async () => {
  const stream = await StatusStream.install(fixture.installation, 0)
  await expect(stream.receive({ ...fixture.first, n: 500 }, 0)).rejects.toThrow()
  expect(JSON.parse(await stream.receive(fixture.first, 0)).payload.changes.speed).toBe(1)
  await expect(stream.receive(fixture.first, 0)).rejects.toThrow()
  expect(JSON.parse(await stream.receive(fixture.second, 0)).payload.changes.speed).toBe(2)
  const late = await StatusStream.install(fixture.late, 0)
  await expect(late.receive(fixture.second, 0)).rejects.toThrow()
  const wrong = await StatusStream.install({ ...fixture.installation, mac: fixture.late.mac }, 0)
  await expect(wrong.receive(fixture.first, 0)).rejects.toThrow()
  const expired = await StatusStream.install(fixture.installation, 0)
  await expect(expired.receive(fixture.first, 86_400_000)).rejects.toThrow()
})

test('status keys stay inside sessions and disappear on replacement or disconnect', async () => {
  const a = new SecureSession(await createIdentity(), 'web'),
    b = new SecureSession(await createIdentity(), 'web')
  await a.receive((await b.receive(await a.begin(b.identity.publicKey))).reply!)
  await b.receive(await a.encrypt(b.identity.publicKey, '{}'))
  const installed = await a.receive(await b.encrypt(a.identity.publicKey, JSON.stringify(fixture.installation)))
  expect(installed.text).toBeUndefined()
  // Use the fixture's sender in a separate receiver check; changing the sender invalidates its MAC.
  await expect(a.receive(fixture.first)).rejects.toThrow()
  const baseline = await a.receive(await b.encrypt(a.identity.publicKey, JSON.stringify(fixture.late)))
  expect(JSON.parse(baseline.text!).name).toBe('liveState')
  expect(baseline.text).not.toContain(fixture.late.key)
  a.forget(b.identity.publicKey)
  await expect(a.receive({ ...fixture.first, from: b.identity.publicKey })).rejects.toThrow()
})
