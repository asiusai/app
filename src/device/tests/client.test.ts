import { expect, test } from 'bun:test'
import { AthenaClient } from '../client.ts'
import { createIdentity } from '../session.ts'

test('client retains the protected identity without exporting it', async () => {
  const identity = await createIdentity()
  const original = new AthenaClient(identity)
  const restored = new AthenaClient(identity)
  expect(restored.publicKey).toBe(original.publicKey)
  expect(restored.identity.signingKey).toBe(identity.signingKey)
})

test('slow decryption cannot let the next relay message overtake an encoded frame', async () => {
  const original = globalThis.WebSocket
  let socket: Socket
  class Socket {
    readyState = 1
    onmessage = async (_event: { data: string }) => {}
    onclose = () => {}
    constructor() {
      socket = this
      queueMicrotask(() => void this.onmessage({ data: JSON.stringify({ type: 'challenge', challenge: 'test' }) }))
    }
    send(text: string) {
      if (JSON.parse(text).type !== 'authenticate') return
      queueMicrotask(() => void this.onmessage({ data: JSON.stringify({ type: 'ready' }) }))
    }
    close() {
      this.readyState = 3
      this.onclose()
    }
  }
  const client = await AthenaClient.fromRandomKeys()
  const started: string[] = [],
    delivered: string[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  Object.defineProperty(client, 'receive', {
    value: async (data: string) => {
      const value = JSON.parse(data).error
      started.push(value)
      if (value === 'first') await gate
      delivered.push(value)
    },
  })
  try {
    globalThis.WebSocket = Socket as unknown as typeof WebSocket
    const peer = (await createIdentity()).publicKey
    await client.connect('wss://test.invalid', peer)
    const first = socket!.onmessage({ data: JSON.stringify({ type: 'peer', from: peer, error: 'first' }) })
    const second = socket!.onmessage({ data: JSON.stringify({ type: 'peer', from: peer, error: 'second' }) })
    await Bun.sleep(0)
    expect(started).toEqual(['first'])
    expect(delivered).toEqual([])
    release()
    await Promise.all([first, second])
    expect(delivered).toEqual(['first', 'second'])
  } finally {
    release()
    client.close()
    globalThis.WebSocket = original
  }
})
