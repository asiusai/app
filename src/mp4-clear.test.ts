import { expect, test } from 'bun:test'
import { clearMp4Fragment, clearMp4Init } from './mp4-clear.ts'
const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]))
const word = (...values: number[]) => {
  const bytes = new Uint8Array(values.length * 4)
  values.forEach((value, index) => new DataView(bytes.buffer).setUint32(index * 4, value))
  return bytes
}
const text = (value: string) => new TextEncoder().encode(value)
const box = (type: string, ...parts: Uint8Array[]) => {
  const bytes = join(...parts)
  return join(word(bytes.length + 8), text(type), bytes)
}
const key = await crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-CTR', false, ['encrypt', 'decrypt'])

test('restores video sample entries while retaining every byte offset', () => {
  const sinf = box('sinf', box('frma', text('avc1')), box('schm', word(0), text('cenc'), word(0)), box('schi', box('tenc', new Uint8Array([0, 0, 0, 0, 0, 0, 1, 16]), new Uint8Array(16))))
  const entry = box('encv', new Uint8Array(78), sinf)
  const init = box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stsd', word(0, 1), entry))))), box('pssh', new Uint8Array(24)))
  const clear = clearMp4Init(init)
  expect(clear.length).toBe(init.length)
  expect(new TextDecoder().decode(clear)).toContain('avc1')
  expect(new TextDecoder().decode(clear)).not.toContain('encv')
  expect(new TextDecoder().decode(clear)).not.toContain('sinf')
  expect(() => clearMp4Init(init.slice(0, -1))).toThrow()
})

for (const subsamples of [false, true])
  test(`decrypts ${subsamples ? 'NAL subsamples' : 'whole audio samples'} and rejects invalid sample bounds`, async () => {
    const clear = new Uint8Array(Array.from({ length: 40 }, (_, i) => i)),
      iv = new Uint8Array(16)
    const lengths = subsamples
      ? [
          { start: 5, size: 13 },
          { start: 22, size: 18 },
        ]
      : [{ start: 0, size: 40 }]
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CTR', counter: iv, length: 128 }, key, join(...lengths.map(({ start, size }) => clear.slice(start, start + size)))))
    const sample = clear.slice()
    let index = 0
    for (const range of lengths) {
      sample.set(encrypted.slice(index, index + range.size), range.start)
      index += range.size
    }
    const aux = subsamples ? new Uint8Array([0, 2, 0, 5, 0, 0, 0, 13, 0, 4, 0, 0, 0, 18]) : new Uint8Array()
    const senc = box('senc', word(subsamples ? 2 : 0, 1), iv, aux)
    const make = (offset: number) => box('moof', box('traf', box('tfhd', word(0x20000, 1)), box('trun', word(0x201, 1, offset, 40)), senc))
    const moof = make(make(0).length + 8)
    const fragment = join(moof, box('mdat', sample))
    const result = await clearMp4Fragment(fragment, key, 1000, new AbortController().signal)
    expect(result.slice(-40)).toEqual(clear)
    expect(new TextDecoder().decode(result)).not.toContain('senc')
    expect(result.length).toBe(fragment.length)
    await expect(clearMp4Fragment(join(make(1), box('mdat', sample)), key, 0, new AbortController().signal)).rejects.toThrow()
    const abort = new AbortController()
    abort.abort()
    await expect(clearMp4Fragment(fragment, key, 0, abort.signal)).rejects.toThrow()
  })
