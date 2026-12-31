import { expect, test } from 'bun:test'
import { CanByteTimeline } from './route-can-bytes.ts'
import { canFrequency } from './route-can-data.ts'

const samples = (values: number[]) => values.map((value, i) => ({ time: i / 10, hex: value.toString(16).padStart(2, '0').toUpperCase(), valid: true }))

test('byte activity distinguishes increase, decrease and repeated changes, then fades', () => {
  const rising = new CanByteTimeline(samples(Array.from({ length: 20 }, (_, i) => i)))
  const falling = new CanByteTimeline(samples(Array.from({ length: 20 }, (_, i) => 30 - i)))
  const periodic = new CanByteTimeline(samples(Array.from({ length: 20 }, (_, i) => i % 2)))
  const up = rising.at(1.9)[0]!,
    down = falling.at(1.9)[0]!,
    changing = periodic.at(1.9)[0]!
  expect(up.hex).toBe('13')
  expect(down.hex).toBe('0B')
  expect(up.active && down.active && changing.active).toBe(true)
  // Golden values from the pinned C++ CabanaColor/byteColor implementation.
  expect(up.light).toBe('rgb(212, 232, 240)')
  expect(down.light).toBe('rgb(240, 212, 212)')
  expect(changing.light).toBe('rgb(236, 234, 247)')
  expect(up.dark).toBe('rgb(65, 80, 86)')
  expect(down.dark).toBe('rgb(94, 72, 73)')
  expect(changing.dark).toBe('rgb(60, 59, 71)')
  const stopped = new CanByteTimeline(samples([...Array.from({ length: 20 }, (_, i) => i), ...Array(40).fill(19)]))
  expect(stopped.at(5.9)[0]?.active).toBe(false)
})

test('seeking replays byte state deterministically, without future samples or changes to newly added bytes', () => {
  const data = samples(Array.from({ length: 30 }, (_, i) => i))
  const timeline = new CanByteTimeline(data)
  const initial = timeline.at(1.5)
  expect(timeline.at(1.5)).toBe(initial)
  timeline.at(2.8)
  expect(timeline.at(1.5)).toEqual(initial)
  expect(timeline.at(-1)).toEqual([])
  expect(timeline.at(0)[0]?.active).toBe(false)
  expect(
    new CanByteTimeline([
      { time: 0, hex: '00', valid: true },
      { time: 1, hex: '00FF', valid: true },
    ])
      .at(1)
      .every((cell) => !cell.active),
  ).toBe(true)
})

test('message frequency follows playback time and excludes stale frames', () => {
  const data = samples(Array.from({ length: 30 }, (_, i) => i))
  expect(canFrequency(data, -1)).toBe(0)
  expect(canFrequency(data, 0)).toBe(0)
  expect(canFrequency(data, 1.5)).toBeCloseTo(10)
  expect(canFrequency(data, 100)).toBe(0)
})

test('byte timeline continues incrementally across pruned live slices without replay', () => {
  const data = samples(Array.from({ length: 30 }, (_, i) => i))
  const timeline = new CanByteTimeline(data, 0)
  timeline.at(1.9)
  const pruned = data.slice(10)
  pruned.push({ time: 3.0, hex: '1E', valid: true })
  timeline.sync(pruned, 10)
  const result = timeline.at(3.0)
  expect(result[0]?.hex).toBe('1E')
  expect(result[0]?.active).toBe(true)
})
