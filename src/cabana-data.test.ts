import { describe, expect, it } from 'bun:test'
import { parseCanPacket } from './cabana-data.ts'

describe('Cabana CAN transport', () => {
  it('requires lossless timestamp strings and explicit byte encoding', () => {
    const packet: import('./cabana-data.ts').CanPacket = { type: 'can', encoding: 'base64', logMonoTime: '10000000000000001', sequence: 1, valid: true, data: [] }
    expect(parseCanPacket(packet)).toEqual(packet)
    expect(() => parseCanPacket({ ...packet, encoding: 'utf8' })).toThrow()
    expect(() => parseCanPacket({ ...packet, sequence: 0.5 })).toThrow()
  })
})

it('records CAN as replayable cereal messages without timestamp rounding', async () => {
  const { encodeCanPacket } = await import('./fixtures/can-packet.ts')
  const { LogReader } = await import('./log-reader/index.ts')
  const packet = parseCanPacket({ type: 'can', encoding: 'base64', logMonoTime: '10000000000000001', sequence: 1, valid: true, data: [{ src: 2, address: 123, dat: 'AID/' }] })
  const events = []
  for await (const event of LogReader(new Blob([encodeCanPacket(packet)]).stream())) events.push(event)
  expect(events[0].Valid).toBe(true)
  expect(events[0].LogMonoTime).toBe(packet.logMonoTime)
  expect(events[0].Can[0].Dat).toBe('AID/')
  expect(events[0].Can[0].Address).toBe(123)
})
