import { expect, test } from 'bun:test'
import { RoutePlayback, type PlaybackFile } from './route-playback.ts'

function gap(time: number, next: number, segments: number[], ends: [number, number][] = []) {
  const video = { currentTime: time, seeking: false, buffered: { length: 1, start: () => next, end: () => next + 5 } }
  const playback = new RoutePlayback(video as unknown as HTMLMediaElement, segments.map((segment) => ({ segment })) as PlaybackFile[], () => {})
  const internal = playback as unknown as { skipGap(): void; fileEnds: Map<number, number> }
  for (const [segment, end] of ends) internal.fileEnds.set(segment, end)
  internal.skipGap()
  return video.currentTime
}

test('buffering cannot jump over recorded frames at a segment boundary or after seeking', () => {
  expect(gap(60, 70, [0, 1])).toBe(60)
  expect(gap(5, 20, [0])).toBe(5)
  expect(gap(59.9, 70, [0, 1])).toBe(59.9)
})

test('only tiny media gaps and confirmed missing recordings can be skipped', () => {
  expect(gap(10, 10.2, [0])).toBe(10.2)
  expect(gap(60, 120, [0, 2])).toBe(120)
  expect(gap(58, 60, [0, 1], [[0, 58]])).toBe(60)
})
