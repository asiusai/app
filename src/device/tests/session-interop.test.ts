import { expect, test } from 'bun:test'
import { createIdentity, SecureSession } from '../session.ts'

const origin = process.env.ASIUS_SESSION_TEST_URL
test.skipIf(!origin)('TypeScript exchanges authenticated traffic with the Python device implementation', async () => {
  const post = (path: string, body: unknown) => fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const device = (await (await post('/session', { transport: 'bluetooth' })).json()) as { id: string; publicKey: string }
  const client = new SecureSession(await createIdentity(), 'bluetooth')
  const exchange = async (wire: unknown) => {
    const response = await post(`/wire/${device.id}`, wire)
    expect(response.status).toBe(200)
    return ((await response.json()) as { wire: Record<string, unknown> }).wire
  }
  await client.receive(await exchange(await client.begin(device.publicKey)))
  for (const text of ['Hello, Tallinn - õäöü', 'x'.repeat(10000)]) {
    const wire = await client.encrypt(device.publicKey, text)
    expect((await client.receive(await exchange(wire))).text).toBe(text)
    expect((await post(`/wire/${device.id}`, wire)).status).toBe(400)
  }
  const valid = await client.encrypt(device.publicKey, 'still connected')
  expect((await post(`/wire/${device.id}`, { ...valid, n: 500 })).status).toBe(400)
  expect((await client.receive(await exchange(valid))).text).toBe('still connected')
})
