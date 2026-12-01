import { expect, test } from 'bun:test'
import { openpilot } from './openpilot.ts'
import type { TransportClient } from './transport.ts'

test('separate tabs sharing an identity only accept their own RPC replies', async () => {
  const sent: any[] = []
  const transport = {
    sendText: async (_to: string, body: string) => {
      sent.push(JSON.parse(body))
      return true
    },
    onmessage: undefined,
  } as unknown as TransportClient
  const first = openpilot(transport, 'device')
  const second = openpilot(transport, 'device')
  const firstResult = first.call('echo', { s: 'first' })
  const secondResult = second.call('echo', { s: 'second' })
  expect(sent[0].id).not.toBe(sent[1].id)
  transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id: sent[1].id, result: 'second' }), 'device')
  transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id: sent[0].id, result: 'first' }), 'device')
  expect(await firstResult).toBe('first')
  expect(await secondResult).toBe('second')
  second.close()
  first.close()
})
