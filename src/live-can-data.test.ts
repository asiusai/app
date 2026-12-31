import { describe, expect, it } from 'bun:test'
import { freezeCanSnapshot, LiveCanData } from './live-can-data.ts'

const packet = (sequence: number, ns: bigint, data = [{ src: 2, address: 0x123, dat: 'AID/' }]) => ({ type: 'can', encoding: 'base64', sequence, logMonoTime: String(10_000_000_000_000_000n + ns), valid: true, data })

describe('live CAN history', () => {
  it('preserves binary bytes, invalid flags and nanosecond differences', () => {
    const history = new LiveCanData()
    history.receive(packet(1, 0n))
    history.receive({ ...packet(2, 1n), valid: false })
    expect(history.snapshot().messages[0]).toEqual({
      key: '2:291',
      address: 0x123,
      bus: 2,
      samples: [
        { time: 0, hex: '0080FF', valid: true },
        { time: 1e-9, hex: '0080FF', valid: false },
      ],
    })
  })
  it('stops at gaps, duplicate packets and backward timestamps', () => {
    const history = new LiveCanData()
    expect(() => history.receive(packet(2, 0n))).toThrow('gap')
    history.receive(packet(1, 1n))
    expect(() => history.receive(packet(1, 2n))).toThrow('gap')
    expect(() => history.receive(packet(3, 2n))).toThrow('gap')
    expect(() => history.receive(packet(2, 0n))).toThrow('backwards')
    expect(history.snapshot().count).toBe(1)
  })
  it('rejects the entire packet when a frame is invalid', () => {
    const history = new LiveCanData()
    for (const frame of [
      { src: 256, address: 0, dat: '' },
      { src: 0, address: -1, dat: '' },
      { src: 0, address: 1, dat: btoa('a'.repeat(65)) },
      { src: 0, address: 1, dat: '!' },
    ]) {
      expect(() => history.receive(packet(1, 0n, [{ src: 0, address: 1, dat: 'AA==' }, frame]))).toThrow()
      expect(history.snapshot().count).toBe(0)
    }
  })
  it('expires history and idle identifiers without changing paused snapshots', () => {
    const history = new LiveCanData()
    history.receive(packet(1, 0n))
    const paused = freezeCanSnapshot(history.snapshot())
    history.receive(packet(2, 1_000_000_000n))
    history.receive(packet(3, 61_000_000_000n))
    // Keep small expired prefixes until the 256-sample pruning threshold avoids per-tick slicing.
    expect(history.snapshot().messages[0].samples.map((sample) => sample.time)).toEqual([0, 1, 61])
    expect(paused.messages[0].samples).toHaveLength(1)
    expect(paused.count).toBe(1)
    expect(history.snapshot(122).messages).toEqual([])
  })
  it('changes catalog version only when a message key enters or leaves the catalog', () => {
    const history = new LiveCanData()
    history.receive(packet(1, 0n))
    expect(history.catalogVersion).toBe(1)
    history.receive(packet(2, 1_000_000_000n))
    expect(history.catalogVersion).toBe(1)
    for (let sequence = 3; sequence <= 320; sequence++) history.receive(packet(sequence, BigInt(sequence - 1) * 1_000_000_000n))
    expect(history.catalogVersion).toBe(1)
    expect(history.snapshot().messages[0].pruned).toBeGreaterThanOrEqual(256)
    expect(history.snapshot(1000).catalogVersion).toBe(2)
    expect(history.snapshot().messages).toHaveLength(0)
  })
  it('bounds message identifiers and frames', () => {
    const identifiers = new LiveCanData()
    identifiers.receive(
      packet(
        1,
        0n,
        Array.from({ length: 4096 }, (_, address) => ({ address, src: 0, dat: '' })),
      ),
    )
    expect(() => identifiers.receive(packet(2, 0n, [{ address: 4096, src: 0, dat: '' }]))).toThrow('memory limit')
    const history = new LiveCanData()
    const frames = Array.from({ length: 4096 }, () => ({ address: 1, src: 0, dat: '' }))
    for (let sequence = 1; sequence <= 122; sequence++) history.receive(packet(sequence, BigInt(sequence), frames))
    expect(() => history.receive(packet(123, 123n, frames))).toThrow('memory limit')
    expect(history.snapshot().count).toBe(122 * 4096)
  })
})
