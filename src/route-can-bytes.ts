// Byte activity follows native Cabana's CanData::compute and byteColor.
// Copyright (c) 2018, Comma.ai, Inc. MIT: app/public/licenses/openpilot.txt.
import { canSampleIndex, type RouteCanSample } from './route-can-data.ts'
import { byteChangeFill } from './route-can-style.ts'
import { decodeHexBytes } from './route-dbc.ts'

type Color = [number, number, number, number]
type Change = { time: number; delta: number; same: number; light: Color; dark: Color }
export type CanByte = { hex: string; light: string; dark: string; active: boolean }
const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0').toUpperCase())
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
const assignColor = (dst: Color, src: Color) => {
  dst[0] = src[0]
  dst[1] = src[1]
  dst[2] = src[2]
  dst[3] = src[3]
}
const blendInPlace = (dst: Color, src: Color) => {
  dst[0] = Math.floor((dst[0] + src[0]) / 2)
  dst[1] = Math.floor((dst[1] + src[1]) / 2)
  dst[2] = Math.floor((dst[2] + src[2]) / 2)
  dst[3] = Math.floor((dst[3] + src[3]) / 2)
}
const fill = (color: Color, dark: boolean) => byteChangeFill([color[0], color[1], color[2]], color[3], dark)

// Keep only the current byte state. Playback processes new frames; backward seeks replay this bounded log segment.
export class CanByteTimeline {
  private samples: RouteCanSample[]
  private base = 0
  private index = -1
  private first = 0
  private previous = new Uint8Array(64)
  private previousLength = 0
  private scratch = new Uint8Array(64)
  private changes: Change[] = []
  private cells: CanByte[] = []

  constructor(samples: RouteCanSample[], pruned = 0) {
    this.samples = samples
    this.base = pruned
    this.index = pruned - 1
    this.first = pruned
  }

  sync(samples: RouteCanSample[], pruned = 0) {
    if (samples === this.samples && pruned === this.base) return
    const delta = pruned - this.base
    // Pointer identity on the first retained sample confirms a pruned or frozen continuation of the same stream.
    if (delta >= 0 && delta < this.samples.length && samples.length > 0 && samples[0] === this.samples[delta]) {
      this.samples = samples
      this.base = pruned
      if (this.first < pruned) this.first = pruned
      if (this.index < pruned - 1) this.index = pruned - 1
      return
    }
    this.samples = samples
    this.base = pruned
    this.index = pruned - 1
    this.first = pruned
    this.previousLength = 0
    this.changes = []
    this.cells = []
  }

  at(time: number): CanByte[] {
    const localTarget = canSampleIndex(this.samples, time)
    const target = localTarget < 0 ? this.base - 1 : this.base + localTarget
    if (target === this.index) return this.cells
    if (target < this.index) {
      this.index = this.base - 1
      this.first = this.base
      this.previousLength = 0
      this.changes = []
      this.cells = []
    }
    while (this.index < target) {
      const sample = this.samples[++this.index - this.base]!
      const byteLen = sample.hex.length >> 1
      if (byteLen > this.scratch.length) {
        this.scratch = new Uint8Array(byteLen)
        this.previous = new Uint8Array(byteLen)
      }
      const bytes = decodeHexBytes(sample.hex, this.scratch)
      while (this.first < this.index && this.samples[this.first - this.base]!.time < sample.time - 59) this.first++
      const duration = sample.time - this.samples[this.first - this.base]!.time
      const frequency = duration > 0 ? (this.index - this.first) / duration : 0
      if (byteLen !== this.previousLength) {
        this.changes = Array.from({ length: byteLen }, () => ({ time: sample.time, delta: 0, same: 0, light: [0, 0, 0, 0], dark: [0, 0, 0, 0] }))
      } else {
        const decay = 255 / (frequency + 1) / 2
        for (let i = 0; i < byteLen; i++) {
          const change = this.changes[i]!
          const delta = bytes[i]! - this.previous[i]!
          if (delta) {
            change.same = Math.max(0, Math.min(16, change.same + (delta < 0 === change.delta < 0 ? 1 : -4)))
            if ((sample.time - change.time) * frequency > 10 || change.same > 8) {
              const color = delta > 0 ? 1 : 2
              assignColor(change.light, lightColors[color]!)
              assignColor(change.dark, darkColors[color]!)
            } else {
              blendInPlace(change.light, lightColors[0]!)
              blendInPlace(change.dark, darkColors[0]!)
            }
            change.time = sample.time
            change.delta = delta
          } else {
            change.light[3] = Math.max(0, Math.round(change.light[3] - decay))
            change.dark[3] = Math.max(0, Math.round(change.dark[3] - decay))
          }
        }
      }
      const swap = this.previous
      this.previous = this.scratch
      this.scratch = swap
      this.previousLength = byteLen
    }
    const cells = new Array<CanByte>(this.previousLength)
    for (let i = 0; i < this.previousLength; i++) {
      const change = this.changes[i]!
      cells[i] = { hex: HEX_BYTES[this.previous[i]!]!, light: fill(change.light, false), dark: fill(change.dark, true), active: change.light[3] > 0 }
    }
    this.cells = cells
    return this.cells
  }
}
