// Byte activity follows native Cabana's CanData::compute and byteColor.
// Copyright (c) 2018, Comma.ai, Inc. MIT: app/public/licenses/openpilot.txt.
import { canSampleIndex, type RouteCanSample } from './route-can-data.ts'
import { byteChangeFill } from './route-can-style.ts'

type Color = [number, number, number, number]
type Change = { time: number; delta: number; same: number; light: Color; dark: Color }
export type CanByte = { hex: string; light: string; dark: string; active: boolean }
const lightColors: Color[] = [
  [102, 86, 169, 64],
  [0, 187, 255, 128],
  [255, 0, 0, 128],
]
// Native CabanaColor::lighter(135).
const darkColors: Color[] = [
  [138, 116, 228, 64],
  [89, 211, 255, 128],
  [255, 89, 89, 128],
]
const blend = (a: Color, b: Color) => a.map((value, i) => Math.floor((value + b[i]!) / 2)) as Color
const fill = (color: Color, dark: boolean) => byteChangeFill([color[0], color[1], color[2]], color[3], dark)

// Keep only the current byte state. Playback processes new frames; backward seeks replay this bounded log segment.
export class CanByteTimeline {
  private index = -1
  private first = 0
  private previous: number[] = []
  private changes: Change[] = []
  private cells: CanByte[] = []

  constructor(private readonly samples: RouteCanSample[]) {}

  at(time: number): CanByte[] {
    const target = canSampleIndex(this.samples, time)
    if (target === this.index) return this.cells
    if (target < this.index) {
      this.index = -1
      this.first = 0
      this.previous = []
      this.changes = []
      this.cells = []
    }
    while (this.index < target) {
      const sample = this.samples[++this.index]!
      const bytes = (sample.hex.match(/../g) ?? []).map((hex) => parseInt(hex, 16))
      while (this.first < this.index && this.samples[this.first]!.time < sample.time - 59) this.first++
      const duration = sample.time - this.samples[this.first]!.time
      const frequency = duration > 0 ? (this.index - this.first) / duration : 0
      if (bytes.length !== this.previous.length) {
        this.changes = bytes.map(() => ({ time: sample.time, delta: 0, same: 0, light: [0, 0, 0, 0], dark: [0, 0, 0, 0] }))
      } else {
        for (let i = 0; i < bytes.length; i++) {
          const change = this.changes[i]!
          const delta = bytes[i]! - this.previous[i]!
          if (delta) {
            change.same = Math.max(0, Math.min(16, change.same + (delta < 0 === change.delta < 0 ? 1 : -4)))
            if ((sample.time - change.time) * frequency > 10 || change.same > 8) {
              const color = delta > 0 ? 1 : 2
              change.light = [...lightColors[color]!]
              change.dark = [...darkColors[color]!]
            } else {
              change.light = blend(change.light, lightColors[0]!)
              change.dark = blend(change.dark, darkColors[0]!)
            }
            change.time = sample.time
            change.delta = delta
          } else {
            for (const color of [change.light, change.dark]) color[3] = Math.max(0, Math.round(color[3] - 255 / (frequency + 1) / 2))
          }
        }
      }
      this.previous = bytes
    }
    this.cells = this.previous.map((value, i) => {
      const change = this.changes[i]!
      return { hex: value.toString(16).padStart(2, '0').toUpperCase(), light: fill(change.light, false), dark: fill(change.dark, true), active: change.light[3] > 0 }
    })
    return this.cells
  }
}
