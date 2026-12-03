import { expect, test } from 'bun:test'
import { PrivateLive } from './private-live.ts'

test('Live authenticates ordered records and rejects replays, changed bytes, reflected controls, and other streams', async () => {
  const keys = crypto.getRandomValues(new Uint8Array(64))
  const key = await crypto.subtle.importKey('raw', keys.subarray(0, 32), 'AES-GCM', false, ['encrypt'])
  const iv = new Uint8Array(12)
  iv[11] = 1
  const record = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('asius-live-v1') }, key, new TextEncoder().encode('\0telemetry'))
  for (const kind of ['replay', 'tamper', 'direction', 'stream', 'plaintext']) {
    const events: string[] = []
    const errors: unknown[] = []
    const contentKeys = kind === 'stream' ? crypto.getRandomValues(new Uint8Array(64)) : keys
    let capture!: (data: ArrayBuffer) => void
    const sent = new Promise<ArrayBuffer>((resolve) => {
      capture = resolve
    })
    const stream = await PrivateLive.create(
      btoa(String.fromCharCode(...contentKeys)),
      { send: capture } as RTCDataChannel,
      'jpeg',
      () => {},
      (e) => events.push(e),
      (e) => errors.push(e),
    )
    let bad = record.slice(0)
    if (kind === 'replay') await stream.receive(record)
    if (kind === 'tamper') new Uint8Array(bad)[0] ^= 1
    if (kind === 'plaintext') bad = new TextEncoder().encode('telemetry').buffer
    if (kind === 'direction') {
      stream.send({ type: 'frameAck', frame: 1 })
      bad = await sent
    }
    await stream.receive(bad)
    await stream.receive(record)
    expect(errors).toHaveLength(1)
    expect(events).toEqual(kind === 'replay' ? ['telemetry'] : [])
  }
})
