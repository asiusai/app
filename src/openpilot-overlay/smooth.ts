import type { OpenpilotModel } from './model.ts'
import type { Point3 } from './projection.ts'

const SIGMA = 0.1
const INV_TWO_SIGMA_SQ = 1 / (2 * SIGMA * SIGMA)
// Ends between two 20 Hz samples, so rounding never drops the sample on one side only.
const REACH = 0.325
// In a lane change the model hands its lines over within a few frames. A line that moved this far is another line.
const REASSIGNED = 1

type Sample = { model: OpenpilotModel; weight: number }

const averagePoint3 = (samples: Sample[], base: Point3, linesKey?: 'laneLines' | 'roadEdges', lineIndex = 0): Point3 => {
  const lx = base.x.length
  const ly = base.y.length
  const lz = base.z.length
  const sx = new Array<number>(lx).fill(0)
  const sy = new Array<number>(ly).fill(0)
  const sz = new Array<number>(lz).fill(0)
  let tx = 0
  let ty = 0
  let tz = 0
  for (let s = 0; s < samples.length; s++) {
    const { model, weight } = samples[s]
    const p = linesKey ? model[linesKey][lineIndex] : model.position
    if (!p) continue
    if (p.x.length === lx) {
      tx += weight
      for (let i = 0; i < lx; i++) sx[i] += weight * p.x[i]
    }
    if (p.y.length === ly) {
      ty += weight
      for (let i = 0; i < ly; i++) sy[i] += weight * p.y[i]
    }
    if (p.z.length === lz) {
      tz += weight
      for (let i = 0; i < lz; i++) sz[i] += weight * p.z[i]
    }
  }
  if (tx) {
    const inv = 1 / tx
    for (let i = 0; i < lx; i++) sx[i] *= inv
  }
  if (ty) {
    const inv = 1 / ty
    for (let i = 0; i < ly; i++) sy[i] *= inv
  }
  if (tz) {
    const inv = 1 / tz
    for (let i = 0; i < lz; i++) sz[i] *= inv
  }
  return { x: tx ? sx : base.x, y: ty ? sy : base.y, z: tz ? sz : base.z }
}

// Each line and its own certainty (probability or deviation) use the same samples.
const averageLines = (samples: Sample[], model: OpenpilotModel, linesKey: 'laneLines' | 'roadEdges', certaintiesKey: 'laneLineProbs' | 'roadEdgeStds') => {
  const srcLines = model[linesKey]
  const srcCerts = model[certaintiesKey]
  const lineCount = srcLines.length
  const same: Sample[][] = new Array(lineCount)
  const outLines: Point3[] = new Array(lineCount)
  for (let index = 0; index < lineCount; index++) {
    const line = srcLines[index]
    const y0 = line.y[0]
    const matching: Sample[] = []
    for (let s = 0; s < samples.length; s++) {
      const sample = samples[s]
      const otherY0 = sample.model[linesKey][index]?.y[0] ?? Infinity
      if (Math.abs(otherY0 - y0) <= REASSIGNED) matching.push(sample)
    }
    same[index] = matching
    outLines[index] = averagePoint3(matching, line, linesKey, index)
  }
  const certCount = srcCerts.length
  const outCerts: number[] = new Array(certCount)
  for (let index = 0; index < certCount; index++) {
    const matching = same[index]
    if (!matching || matching.length === 0) {
      outCerts[index] = srcCerts[index]
      continue
    }
    let sum = 0
    let total = 0
    for (let s = 0; s < matching.length; s++) {
      const arr = matching[s].model[certaintiesKey]
      if (index < arr.length) {
        const w = matching[s].weight
        total += w
        sum += w * arr[index]
      }
    }
    outCerts[index] = total ? sum / total : srcCerts[index]
  }
  return { lines: outLines, certainties: outCerts }
}

// The model's 20 Hz outputs jitter. Recorded frames show a centered Gaussian average over time, so the lines
// stay calm without lag. Live cannot use it: it needs the frames that follow.
export function smoothModels<Frame extends { time: number; model?: OpenpilotModel }>(frames: Frame[]): Frame[] {
  let start = 0
  const len = frames.length
  const out: Frame[] = new Array(len)
  for (let i = 0; i < len; i++) {
    const frame = frames[i]
    const { model, time } = frame
    const minTime = time - REACH
    while (frames[start].time < minTime) start++
    if (!model) {
      out[i] = frame
      continue
    }
    const maxTime = time + REACH
    const samples: Sample[] = []
    for (let index = start; index < len && frames[index].time <= maxTime; index++) {
      const other = frames[index]
      if (other.model) {
        const dt = other.time - time
        samples.push({ model: other.model, weight: Math.exp(-dt * dt * INV_TWO_SIGMA_SQ) })
      }
    }
    const lanes = averageLines(samples, model, 'laneLines', 'laneLineProbs')
    const edges = averageLines(samples, model, 'roadEdges', 'roadEdgeStds')
    out[i] = {
      ...frame,
      model: {
        position: averagePoint3(samples, model.position),
        laneLines: lanes.lines,
        laneLineProbs: lanes.certainties,
        roadEdges: edges.lines,
        roadEdgeStds: edges.certainties,
      },
    }
  }
  return out
}
