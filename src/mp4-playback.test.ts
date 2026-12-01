import { expect, test } from 'bun:test'
import { mp4AudioCodecs, withMp4Audio } from './mp4-playback.ts'
import type { PlaybackFile } from './route-playback.ts'

const join = (...arrays: Uint8Array[]) => new Uint8Array(arrays.flatMap((array) => [...array]))
const box = (name: string, bytes: Uint8Array) => {
  const header = new Uint8Array(8)
  new DataView(header.buffer).setUint32(0, bytes.length + 8)
  header.set(new TextEncoder().encode(name), 4)
  return join(header, bytes)
}
// MPEG-4 ES_Descriptor, DecoderConfigDescriptor and AAC-LC AudioSpecificConfig.
const esds = box('esds', new Uint8Array([0, 0, 0, 0, 3, 22, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 5, 2, 0x11, 0x90]))
const init = (encrypted = true) => box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stsd', join(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box(encrypted ? 'enca' : 'mp4a', join(new Uint8Array(28), esds)))))))))

test('declares the AAC track from clear and encrypted MP4 sample descriptions', () => {
  expect(mp4AudioCodecs(init())).toEqual(['mp4a.40.2'])
  expect(mp4AudioCodecs(init(false))).toEqual(['mp4a.40.2'])
  expect(mp4AudioCodecs(box('moov', new Uint8Array()))).toEqual([])
})

test('rejects truncated boxes, out-of-range descriptors and malformed entry counts', () => {
  expect(() => mp4AudioCodecs(init().slice(0, -1))).toThrow('invalid MP4')
  const bad = init()
  const index = new TextDecoder('latin1').decode(bad).indexOf('esds')
  bad[index + 9] = 127
  expect(() => mp4AudioCodecs(bad)).toThrow('invalid MP4')
  const badCount = init()
  const stsd = new TextDecoder('latin1').decode(badCount).indexOf('stsd')
  badCount[stsd + 11] = 2
  expect(() => mp4AudioCodecs(badCount)).toThrow('invalid MP4')
})

test('reads verified init once, preserves signed metadata, and includes audio only in playback MIME', async () => {
  const bytes = init()
  const manifest = { codec: 'avc1.640028', contentType: 'video/mp4; codecs="avc1.640028"', fragments: [{ kind: 'init' as const, offset: 0, length: bytes.length }] }
  let reads = 0
  const original: PlaybackFile = {
    segment: 0,
    manifest: async () => manifest,
    read: async () => {
      reads++
      return bytes
    },
  }
  const [file] = withMp4Audio([original])
  const signal = new AbortController().signal
  await file.manifest(signal, true)
  expect(reads).toBe(0)
  expect((await file.manifest(signal)).contentType).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"')
  await file.read(manifest.fragments[0], signal)
  expect(reads).toBe(1)
  expect(manifest.contentType).toBe('video/mp4; codecs="avc1.640028"')
  const [unverified] = withMp4Audio([
    {
      ...original,
      read: async () => {
        throw new Error('Signature verification failed')
      },
    },
  ])
  await expect(unverified.manifest(signal)).rejects.toThrow('Signature verification failed')
})
