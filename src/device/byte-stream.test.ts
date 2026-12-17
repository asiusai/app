import { expect, test } from 'bun:test'
import { ByteStream } from './byte-stream.ts'

const limits = { chunk: 4, window: 8 }

test('byte streams send chunks within the window and wait for acknowledgements', async () => {
  const sent: Record<string, unknown>[] = []
  const stream = new ByteStream('s1', limits, async (payload) => void sent.push(payload))
  const writing = stream.write(new Uint8Array(12).fill(65))
  await Bun.sleep(5)
  // Two chunks fill the window. The third waits.
  expect(sent.map((payload) => payload.data)).toEqual(['QUFBQQ==', 'QUFBQQ=='])
  expect(stream.acknowledged(9)).toBe(false)
  expect(stream.acknowledged(4)).toBe(true)
  await writing
  expect(sent).toHaveLength(3)
  expect(sent.every((payload) => payload.action === 'data' && payload.sessionId === 's1')).toBe(true)
})

test('byte streams acknowledge consumed bytes together and stop after close', async () => {
  const sent: Record<string, unknown>[] = []
  const stream = new ByteStream('s1', { chunk: 4, window: 16 }, async (payload) => void sent.push(payload))
  stream.consumed(1)
  stream.consumed(1)
  expect(sent).toEqual([])
  await Bun.sleep(40)
  expect(sent).toEqual([{ action: 'ack', sessionId: 's1', bytes: 2 }])
  stream.consumed(4)
  expect(sent.at(-1)).toEqual({ action: 'ack', sessionId: 's1', bytes: 4 })
  const blocked = stream.write(new Uint8Array(20))
  stream.close()
  await expect(blocked).rejects.toThrow('closed')
})
