import { expect, test } from 'bun:test'
import { canSampleIndex, uploadedCanLogs } from './route-can-data.ts'
import { readRouteLogData } from './route-log-data.ts'
import type { RouteBrowserFile } from './route-files.tsx'
import { encodeCanPacket } from './fixtures/can-packet.ts'
import { routeLogEvents } from './route-log-events.ts'
import { Message, Uint64 } from 'capnp-ts'
import { Event } from './log-reader/capnp/log.capnp.ts'

async function* events(values: any[]) {
  yield* values
}
const readRouteCan = async (events: AsyncIterable<any>, segment: number, offset = 0) => (await readRouteLogData(events, segment, true, offset)).can!
const frame = (address = 0x123, src = 0, dat = 'AID/') => ({ Address: address, Src: src, Dat: Uint8Array.from(atob(dat), (byte) => byte.charCodeAt(0)) })
test('only uploaded full logs enable CAN analysis', () => {
  const files = [
    { name: 'qlog.zst', storage: { uploadedAt: 1 } },
    { name: 'rlog.zst', storage: { uploadedAt: 0 } },
    { name: 'rlog.zst', expected: true },
    { name: 'rlog.zst', segment: 2, storage: { uploadedAt: 10 } },
    { name: 'rlog.bz2', segment: 1, storage: { uploadedAt: 10 } },
  ] as RouteBrowserFile[]
  expect(uploadedCanLogs(files)).toEqual([files[4]!, files[3]!])
})
test('CAN uses camera clock, separates buses and preserves payload and invalid flags', async () => {
  const log = await readRouteCan(
    events([
      { LogMonoTime: '100000000000', CarParams: { CarFingerprint: 'TESLA_MODEL_3' } },
      { LogMonoTime: '100200000000', Can: [frame(), frame(0x123, 1)] },
      { LogMonoTime: '100300000000', Valid: false, Can: [frame(0x123, 0, 'AA==')] },
      { LogMonoTime: '100100000000', RoadEncodeIdx: { TimestampEof: '100150000000', SegmentId: 2 } },
    ]),
    2,
  )
  expect(log.count).toBe(3)
  expect(log.fingerprint).toBe('TESLA_MODEL_3')
  expect(log.messages).toHaveLength(2)
  expect(log.messages[0]!.samples[0]!.time).toBeCloseTo(120.15)
  expect(log.messages[0]!.samples[0]!.hex).toBe('0080FF')
  expect(log.messages[0]!.samples[1]!.valid).toBe(false)
  expect(canSampleIndex(log.messages[0]!.samples, 120)).toBe(-1)
  expect(canSampleIndex(log.messages[0]!.samples, 120.16)).toBe(0)
  expect(canSampleIndex(log.messages[0]!.samples, 130)).toBe(1)
})
test('real cereal CAN packets decode through the shared log reader', async () => {
  const raw = encodeCanPacket({ type: 'can', sequence: 1, logMonoTime: '10000000000', valid: true, encoding: 'base64', data: [{ address: 0x123, src: 2, dat: 'AP8=' }] })
  const log = await readRouteCan(routeLogEvents(new Blob([raw]).stream()), 1)
  expect(log.messages[0]).toEqual({ key: '2:291', address: 291, bus: 2, samples: [{ time: 60, hex: '00FF', valid: true }] })
})
test('selective CAN decoding preserves the first event clock, car identity and preview camera timing', async () => {
  const event = (time: number, fill: (event: Event) => void) => {
    const message = new Message()
    const root = message.initRoot(Event)
    root.setLogMonoTime(Uint64.fromHexString(BigInt(time * 1e9).toString(16)))
    fill(root)
    return message.toArrayBuffer()
  }
  const other = event(100, (root) => root.initCarState())
  const car = event(101, (root) => root.initCarParams().setCarFingerprint('TESLA_MODEL_3'))
  const camera = event(102, (root) => {
    const index = root.initQRoadEncodeIdx()
    index.setTimestampEof(Uint64.fromHexString(BigInt(102 * 1e9).toString(16)))
    index.setSegmentId(20)
  })
  const packet = encodeCanPacket({ type: 'can', sequence: 1, logMonoTime: '102500000000', valid: false, encoding: 'base64', data: [{ address: 0x123, src: 0, dat: 'AP8=' }] })
  const log = await readRouteCan(routeLogEvents(new Blob([other, car, camera, packet]).stream()), 2)
  expect(log.fingerprint).toBe('TESLA_MODEL_3')
  expect(log.messages[0]?.samples).toEqual([{ time: 121.5, hex: '00FF', valid: false }])
  const noCamera = await readRouteCan(routeLogEvents(new Blob([other, packet]).stream()), 2)
  expect(noCamera.messages[0]?.samples[0]?.time).toBe(122.5)
})
test('clipped demos retain camera alignment and CAN-FD bytes', async () => {
  const payload = btoa(String.fromCharCode(...Array.from({ length: 64 }, (_, index) => index)))
  const log = await readRouteCan(events([{ LogMonoTime: '130100000000', RoadEncodeIdx: { TimestampEof: '130100000000', SegmentId: 602 }, Can: [frame(0x1fffffff, 192, payload)] }]), 0, 30)
  expect(log.messages[0]!.samples[0]!.time).toBeCloseTo(0.1)
  expect(log.messages[0]!.samples[0]!.hex).toHaveLength(128)
})
test('reject invalid identifiers and oversized payloads', async () => {
  await expect(readRouteCan(events([{ LogMonoTime: '1000000000', Can: [frame(-1)] }]), 0)).rejects.toThrow('identifier')
  await expect(readRouteCan(events([{ LogMonoTime: '1000000000', Can: [frame(1, 0, btoa('x'.repeat(65)))] }]), 0)).rejects.toThrow('length')
})

test('interrupted Zstandard tails retain complete CAN frames, while other errors still fail', async () => {
  const event = { LogMonoTime: '1000000000', Can: [frame()] }
  async function* interrupted(error: Error, withFrame = true) {
    if (withFrame) yield event
    throw error
  }
  const eof = Object.assign(new Error('unexpected EOF'), { code: 5 })
  const log = await readRouteCan(interrupted(eof), 4)
  expect(log.count).toBe(1)
  expect(log.truncated).toBe(true)
  expect(log.messages[0]?.samples[0]?.hex).toBe('0080FF')
  await expect(readRouteCan(interrupted(eof, false), 4)).rejects.toThrow('unexpected EOF')
  await expect(readRouteCan(interrupted(new Error('Invalid checksum')), 4)).rejects.toThrow('Invalid checksum')
})

test('an unfinished compressed block keeps the preceding complete cereal frames', async () => {
  const raw = encodeCanPacket({ type: 'can', sequence: 1, logMonoTime: '10000000000', valid: true, encoding: 'base64', data: [{ address: 0x123, src: 2, dat: 'AP8=' }] })
  const compressed = new Uint8Array(Bun.zstdCompressSync(raw))
  const log = await readRouteCan(routeLogEvents(new Blob([compressed, compressed.subarray(0, compressed.length - 1)]).stream()), 4)
  expect(log.count).toBe(1)
  expect(log.truncated).toBe(true)
  expect(log.messages[0]?.samples[0]?.hex).toBe('00FF')
})

test('recovery drains all complete decompressed blocks regardless of input chunk size', async () => {
  const raw = new Uint8Array(encodeCanPacket({ type: 'can', sequence: 1, logMonoTime: '10000000000', valid: true, encoding: 'base64', data: [{ address: 0x123, src: 2, dat: 'AP8=' }] }))
  const bytes = new Uint8Array(raw.length * 5000)
  for (let offset = 0; offset < bytes.length; offset += raw.length) bytes.set(raw, offset)
  const complete = Bun.zstdCompressSync(bytes)
  const broken = complete.subarray(0, complete.length - 1)
  const counts = []
  for (const chunkSize of [17, 1000, broken.length]) {
    let offset = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= broken.length) return controller.close()
        controller.enqueue(broken.subarray(offset, offset + chunkSize))
        offset += chunkSize
      },
    })
    const log = await readRouteCan(routeLogEvents(stream), 0)
    expect(log.truncated).toBe(true)
    counts.push(log.count)
  }
  expect(counts[0]).toBeGreaterThan(0)
  expect(new Set(counts).size).toBe(1)
})
