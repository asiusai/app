// Native Cabana colors and heatmap calculations. Copyright (c) 2018, Comma.ai, Inc.
// MIT license: app/public/licenses/openpilot.txt.
import { decodeHexBytes, type DbcSignal } from './route-dbc.ts'
import type { RouteCanSample } from './route-can-data.ts'
type Color = [number, number, number]
const textEncoder = new TextEncoder()

export const signalBits = (signal: DbcSignal) => {
  const bits: number[] = []
  let bit = signal.start
  for (let i = 0; i < signal.size; i++) {
    bits.push(bit)
    bit = signal.little ? bit + 1 : (bit & 7) === 0 ? bit + 15 : bit - 1
  }
  return bits
}

// Same libstdc++ hash as native Cabana and its browser adapter.
function stringHash(text: string) {
  const bytes = textEncoder.encode(text),
    m = 0xc6a4a7935bd1e995n
  const uint64 = (n: bigint) => BigInt.asUintN(64, n)
  let hash = 0xc70f6907n ^ uint64(BigInt(bytes.length) * m),
    offset = 0
  for (; offset + 8 <= bytes.length; offset += 8) {
    let value = 0n
    for (let i = 0; i < 8; i++) value |= BigInt(bytes[offset + i]!) << BigInt(8 * i)
    value = uint64(value * m)
    value ^= value >> 47n
    hash = uint64((hash ^ uint64(value * m)) * m)
  }
  let tail = 0n
  for (let i = offset; i < bytes.length; i++) tail |= BigInt(bytes[i]!) << BigInt(8 * (i - offset))
  if (offset < bytes.length) hash = uint64((hash ^ tail) * m)
  hash ^= hash >> 47n
  hash = uint64(hash * m)
  return hash ^ (hash >> 47n)
}

export function signalColor(signal: DbcSignal): Color {
  const bits = signalBits(signal),
    lsb = signal.little ? signal.start : bits.at(-1)!
  const hash = stringHash(signal.name),
    f = Math.fround
  const h = f((19 * lsb) / 64) % 1,
    s = f(0.25 + f(f(0.25 * Number(hash & 255n)) / 255)),
    v = f(0.75 + f(f(0.25 * Number((hash >> 8n) & 255n)) / 255))
  const c = f(v * s),
    x = f(c * f(1 - Math.abs((f(h * 6) % 2) - 1))),
    m = f(v - c)
  const channels = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][Math.floor(h * 6) % 6]!
  return channels.map((channel) => Math.floor(f(f(channel + m) * 255) + 0.5)) as Color
}
const linear = (value: number) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)
function bound(color: Color, limit: number, minimum: boolean): Color {
  const current = color.reduce((sum, channel, i) => sum + linear(channel) * [0.2126, 0.7152, 0.0722][i]!, 0)
  if (minimum ? current >= limit : current <= limit) return color
  return color.map((channel) => {
    const c = linear(channel),
      value = minimum ? c + ((1 - c) * (limit - current)) / (1 - current) : (c * limit) / current
    const srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055
    return Math.max(0, Math.min(255, minimum ? Math.ceil(srgb * 255) : Math.floor(srgb * 255)))
  }) as Color
}
const composite = (color: Color, base: Color, alpha: number) => color.map((channel, i) => Math.round((channel * alpha + base[i]! * (255 - alpha)) / 255)) as Color
export const cssColor = (color: Color) => `rgb(${color.join(', ')})`
export function signalFill(color: Color, activity: number, dark: boolean) {
  const alpha = 96 + Math.floor((activity * 159) / 255)
  return cssColor(composite(bound(color, 0.18, !dark), dark ? [43, 44, 45] : [255, 255, 255], alpha))
}
export function signalHighlight(color: Color) {
  return cssColor(bound(bound(color, 0.175, true), 0.18, false))
}
export function signalOutline(color: Color, dark: boolean) {
  return cssColor(bound(color, dark ? 0.67 : 0.02, dark))
}

export function activityFill(alpha: number, dark: boolean) {
  if (!alpha) return cssColor(dark ? [43, 44, 45] : [255, 255, 255])
  const fill = composite([102, 86, 169], dark ? [43, 44, 45] : [255, 255, 255], alpha)
  return cssColor(bound(composite(dark ? [0, 0, 0] : [255, 255, 255], fill, dark ? 115 : 40), 0.18, !dark))
}
export function byteFill(alpha: number, dark: boolean) {
  return byteChangeFill([102, 86, 169], alpha, dark)
}
export function byteChangeFill(color: Color, alpha: number, dark: boolean) {
  if (!alpha) return 'transparent'
  // Native byteColor(): preserve hue, cap saturation at 0.30, and set value to 0.86.
  const max = Math.max(...color),
    min = Math.min(...color)
  const saturation = max ? Math.min((max - min) / max, 0.3) : 0
  const tint = color.map((value) => Math.round(255 * 0.86 * (1 - saturation + (max === min ? 0 : (saturation * (value - min)) / (max - min))))) as Color
  const fill = composite(dark ? bound(tint, 0.16, false) : tint, dark ? [43, 44, 45] : [255, 255, 255], alpha)
  return cssColor(dark ? fill : composite([255, 255, 255], fill, 40))
}

export type MessageActivity = { bits: number[]; bytes: number[] }

// Incremental full-range heatmap: counts adjacent sample transitions without rescanning
// already processed frames on live appends or front-pruned 60 s windows.
export class CanActivityTracker {
  private samples: RouteCanSample[] = []
  private pruned = 0
  private count = 0
  private size = 0
  private counts = new Uint32Array(0)
  private byteCounts = new Uint32Array(0)
  private previous = new Uint8Array(64)
  private current = new Uint8Array(64)
  private previousLength = 0
  private cached?: MessageActivity

  private ensureScratch(len: number) {
    if (len > this.current.length) {
      const nextPrev = new Uint8Array(len)
      nextPrev.set(this.previous)
      this.previous = nextPrev
      this.current = new Uint8Array(len)
    }
  }

  private applyTransition(leftHex: string, rightHex: string, delta: 1 | -1) {
    const leftLen = leftHex.length >> 1
    const rightLen = rightHex.length >> 1
    const compareLen = Math.min(this.size, leftLen, rightLen)
    if (!compareLen) return
    this.ensureScratch(Math.max(leftLen, rightLen))
    const left = decodeHexBytes(leftHex, this.previous)
    const right = decodeHexBytes(rightHex, this.current)
    for (let i = 0; i < compareLen; i++) {
      const diff = right[i]! ^ left[i]!
      if (!diff) continue
      this.byteCounts[i] = (this.byteCounts[i]! + delta) >>> 0
      const base = i * 8
      for (let bit = 0; bit < 8; bit++) {
        if (diff & (1 << bit)) this.counts[base + bit] = (this.counts[base + bit]! + delta) >>> 0
      }
    }
  }

  private format(): MessageActivity {
    let maxBit = 1
    for (let i = 0; i < this.counts.length; i++) if (this.counts[i]! > maxBit) maxBit = this.counts[i]!
    let maxByte = 1
    for (let i = 0; i < this.byteCounts.length; i++) if (this.byteCounts[i]! > maxByte) maxByte = this.byteCounts[i]!
    const scale = 255 / Math.log2(1 + 1.2 * maxBit)
    const byteMax = Math.log2(1 + 1.2 * maxByte)
    return {
      bits: Array.from(this.counts, (count) => (count ? Math.floor(Math.min(255, Math.max(10, Math.log2(1 + count * 1.2) * scale))) : 0)),
      bytes: Array.from(this.byteCounts, (count) => Math.floor(255 * (Math.log2(1 + count * 1.2) / byteMax))),
    }
  }

  update(samples: RouteCanSample[], size: number, pruned = 0, limit = samples.length): MessageActivity {
    const targetCount = Math.min(limit, samples.length)
    let start = 0
    if (size === this.size && this.cached) {
      if (samples === this.samples && pruned === this.pruned && targetCount === this.count) return this.cached
      if (samples === this.samples && pruned === this.pruned && targetCount > this.count) {
        start = this.count
      } else {
        const delta = pruned - this.pruned
        if (delta >= 0 && delta < this.count && targetCount > 0 && samples[0] === this.samples[delta] && this.count - delta <= targetCount) {
          // Subtract transitions dropped off the front of the live rolling window.
          const oldSamples = this.samples
          for (let s = 1; s <= delta; s++) this.applyTransition(oldSamples[s - 1]!.hex, oldSamples[s]!.hex, -1)
          const retained = this.count - delta
          this.samples = samples
          this.pruned = pruned
          this.count = retained
          if (retained > 0) {
            const lastHex = samples[retained - 1]!.hex
            const lastLen = lastHex.length >> 1
            this.ensureScratch(lastLen)
            decodeHexBytes(lastHex, this.previous)
            this.previousLength = lastLen
          } else {
            this.previousLength = 0
          }
          start = retained
        } else {
          this.reset(samples, size, pruned)
        }
      }
    } else {
      this.reset(samples, size, pruned)
    }

    for (let s = start; s < targetCount; s++) {
      const hex = samples[s]!.hex
      const len = hex.length >> 1
      this.ensureScratch(len)
      const bytes = decodeHexBytes(hex, this.current)
      const compareLen = Math.min(this.size, this.previousLength, len)
      for (let i = 0; i < compareLen; i++) {
        const diff = bytes[i]! ^ this.previous[i]!
        if (!diff) continue
        this.byteCounts[i]!++
        const base = i * 8
        for (let bit = 0; bit < 8; bit++) if (diff & (1 << bit)) this.counts[base + bit]!++
      }
      const swap = this.previous
      this.previous = this.current
      this.current = swap
      this.previousLength = len
    }
    this.count = targetCount
    this.cached = this.format()
    return this.cached
  }

  private reset(samples: RouteCanSample[], size: number, pruned: number) {
    this.samples = samples
    this.size = size
    this.pruned = pruned
    this.count = 0
    this.counts = new Uint32Array(size * 8)
    this.byteCounts = new Uint32Array(size)
    this.previousLength = 0
    this.cached = undefined
  }
}

// Cabana's full-range heatmap: count adjacent samples, excluding newly appearing bytes.
export function messageActivity(samples: RouteCanSample[], size: number): MessageActivity {
  return new CanActivityTracker().update(samples, size)
}
