import { expect, test } from 'bun:test'
import { smoothModels } from './smooth.ts'

const line = (y: number) => ({ x: [0, 50], y: [y, y], z: [0, 0] })
const frame = (index: number, left: number, probability = 0.9) => ({
  time: 100 + index / 20,
  model: { position: line(0), laneLines: [left - 3.6, left, left + 3.6, left + 7.2].map(line), laneLineProbs: [0.5, probability, 0.9, 0.5], roadEdges: [-7, 7].map(line), roadEdgeStds: [0.2, 0.4] },
})
const lefts = (frames: ReturnType<typeof frame>[]) => smoothModels(frames).map(({ model }) => model.laneLines[1].y[0])

test('recorded model lines lose frame jitter', () => {
  const smoothed = lefts(Array.from({ length: 40 }, (_, index) => frame(index, -1.8 + (index % 2 ? 0.1 : -0.1))))
  for (const y of smoothed.slice(8, -8)) expect(Math.abs(y + 1.8)).toBeLessThan(0.005)
})

test('steady movement keeps its timing', () => {
  const smoothed = lefts(Array.from({ length: 40 }, (_, index) => frame(index, -1.8 + index * 0.04)))
  smoothed.slice(8, -8).forEach((y, index) => expect(y).toBeCloseTo(-1.8 + (index + 8) * 0.04, 6))
})

test('lines that the model reassigns in a lane change switch at once, with their probability', () => {
  const smoothed = smoothModels(Array.from({ length: 40 }, (_, index) => (index < 20 ? frame(index, -3.4, 0.1) : frame(index, 0, 0.9))))
  expect(smoothed[19].model.laneLines[1].y[0]).toBeCloseTo(-3.4, 6)
  expect(smoothed[19].model.laneLineProbs[1]).toBeCloseTo(0.1, 6)
  expect(smoothed[20].model.laneLines[1].y[0]).toBeCloseTo(0, 6)
  expect(smoothed[20].model.laneLineProbs[1]).toBeCloseTo(0.9, 6)
})

test('gaps, missing models, and missing lines are never filled in', () => {
  const empty = { position: line(0), laneLines: [], laneLineProbs: [], roadEdges: [], roadEdgeStds: [] }
  const frames = [frame(0, -1.8), { time: 100.05, model: undefined }, { time: 100.1, model: empty }, frame(20, -1.2)]
  const smoothed = smoothModels(frames)
  expect(smoothed.map(({ time }) => time)).toEqual(frames.map(({ time }) => time))
  expect(smoothed[0].model?.laneLines[1].y[0]).toBeCloseTo(-1.8, 9)
  expect(smoothed[1].model).toBeUndefined()
  expect(smoothed[2].model?.laneLines).toEqual([])
  expect(smoothed[3].model?.laneLines[1].y[0]).toBeCloseTo(-1.2, 9)
  expect(smoothModels([])).toEqual([])
})
