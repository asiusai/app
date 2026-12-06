import type { OpenpilotModel } from './model.ts'
import type { Point3 } from './projection.ts'

const SIGMA = 0.1
// Ends between two 20 Hz samples, so rounding never drops the sample on one side only.
const REACH = 0.325
// In a lane change the model hands its lines over within a few frames. A line that moved this far is another line.
const REASSIGNED = 1

type Sample = { model: OpenpilotModel; weight: number }

const average = (samples: Sample[], base: number[], pick: (model: OpenpilotModel) => number[] | undefined) => {
  const sum = new Array<number>(base.length).fill(0)
  let total = 0
  for (const { model, weight } of samples) {
    const values = pick(model)
    if (values?.length !== base.length) continue
    total += weight
    for (let index = 0; index < base.length; index++) sum[index] += weight * values[index]
  }
  return total ? sum.map((value) => value / total) : base
}

const averagePoints = (samples: Sample[], base: Point3, pick: (model: OpenpilotModel) => Point3 | undefined): Point3 => ({
  x: average(samples, base.x, (model) => pick(model)?.x),
  y: average(samples, base.y, (model) => pick(model)?.y),
  z: average(samples, base.z, (model) => pick(model)?.z),
})

// Each line and its own certainty (probability or deviation) use the same samples.
const averageLines = (samples: Sample[], model: OpenpilotModel, lines: 'laneLines' | 'roadEdges', certainties: 'laneLineProbs' | 'roadEdgeStds') => {
  const same = model[lines].map((line, index) => samples.filter((sample) => Math.abs((sample.model[lines][index]?.y[0] ?? Infinity) - line.y[0]) <= REASSIGNED))
  return {
    lines: model[lines].map((line, index) => averagePoints(same[index], line, (other) => other[lines][index])),
    certainties: model[certainties].map((value, index) => average(same[index] ?? [], [value], (other) => other[certainties].slice(index, index + 1))[0]),
  }
}

// The model's 20 Hz outputs jitter. Recorded frames show a centered Gaussian average over time, so the lines
// stay calm without lag. Live cannot use it: it needs the frames that follow.
export function smoothModels<Frame extends { time: number; model?: OpenpilotModel }>(frames: Frame[]): Frame[] {
  let start = 0
  return frames.map((frame) => {
    const { model, time } = frame
    while (frames[start].time < time - REACH) start++
    if (!model) return frame
    const samples: Sample[] = []
    for (let index = start; index < frames.length && frames[index].time <= time + REACH; index++) {
      const other = frames[index]
      if (other.model) samples.push({ model: other.model, weight: Math.exp(-((other.time - time) ** 2) / (2 * SIGMA ** 2)) })
    }
    const lanes = averageLines(samples, model, 'laneLines', 'laneLineProbs')
    const edges = averageLines(samples, model, 'roadEdges', 'roadEdgeStds')
    return {
      ...frame,
      model: {
        position: averagePoints(samples, model.position, (other) => other.position),
        laneLines: lanes.lines,
        laneLineProbs: lanes.certainties,
        roadEdges: edges.lines,
        roadEdgeStds: edges.certainties,
      },
    }
  })
}
