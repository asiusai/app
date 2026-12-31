import type { RouteBrowserFile } from './route-files.tsx'

export type RouteCanSample = { time: number; hex: string; valid: boolean }
export type RouteCanMessage = { key: string; address: number; bus: number; samples: RouteCanSample[]; pruned?: number }
export type RouteCanLog = { messages: RouteCanMessage[]; count: number; fingerprint?: string; truncated?: boolean }
export const uploadedCanLogs = (files: RouteBrowserFile[]) => files.filter((file) => /^rlog(?:\.|$)/.test(file.name) && !!file.storage?.uploadedAt).sort((a, b) => a.segment - b.segment)
export const canAddress = (address: number) => `0x${address.toString(16).toUpperCase().padStart(3, '0')}`
export const canBytes = (hex: string) => hex.match(/.{2}/g) ?? []
const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0').toUpperCase())
export function canSampleIndex(samples: RouteCanSample[], time: number) {
  let low = 0,
    high = samples.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (samples[mid]!.time <= time) low = mid + 1
    else high = mid
  }
  return low - 1
}

export function canFrequency(samples: RouteCanSample[], time: number) {
  const last = canSampleIndex(samples, time)
  let first = canSampleIndex(samples, time - 59)
  if (first < 0 || samples[first]!.time < time - 59) first++
  if (last <= first) return 0
  const duration = samples[last]!.time - samples[first]!.time
  return duration > 0 ? (last - first) / duration : 0
}

// Parse only one segment. Keep CAN payloads intact, including invalid-event flags.
export function createRouteCan(segment: number, clipOffset = 0) {
  const messages = new Map<number, RouteCanMessage>()
  let count = 0
  let fingerprint: string | undefined
  let first: number | undefined
  let cameraOrigin: number | undefined
  const add = (event: any) => {
    const time = Number(event.LogMonoTime) / 1e9
    if (!Number.isFinite(time) || time < 0) return
    first ??= time
    if (typeof event.CarParams?.CarFingerprint === 'string') fingerprint = event.CarParams.CarFingerprint
    const index = event.RoadEncodeIdx ?? event.QRoadEncodeIdx
    if (index && cameraOrigin === undefined) {
      const origin = Number(index.TimestampEof) / 1e9 - Number(index.SegmentId ?? 0) / 20
      if (Number.isFinite(origin)) cameraOrigin = origin
    }
    const frames = event.Can
    if (!frames) return
    const valid = event.Valid !== false
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]
      const address = Number(frame.Address),
        bus = Number(frame.Src)
      if (!Number.isInteger(address) || address < 0 || address > 0x1fffffff || !Number.isInteger(bus) || bus < 0 || bus > 255) throw new Error('Invalid CAN message identifier')
      const binary: Uint8Array = frame.Dat
      if (!(binary instanceof Uint8Array)) throw new Error('Invalid CAN payload encoding')
      if (binary.length > 64) throw new Error('Invalid CAN payload length')
      if (++count > 500000) throw new Error('This log segment exceeds the CAN viewer memory limit.')
      const id = bus * 0x20000000 + address
      let message = messages.get(id)
      if (!message) {
        if (messages.size >= 4096) throw new Error('This log contains too many CAN message identifiers.')
        message = { key: `${bus}:${address}`, address, bus, samples: [] }
        messages.set(id, message)
      }
      let hex = ''
      for (let j = 0; j < binary.length; j++) hex += hexBytes[binary[j]]
      message.samples.push({ time, hex, valid })
    }
  }
  const addRawFrame = (time: number, valid: boolean, address: number, bus: number, buf: Uint8Array, datStart: number, datLen: number) => {
    if (!Number.isFinite(time) || time < 0) return
    first ??= time
    if (address < 0 || address > 0x1fffffff || bus < 0 || bus > 255) throw new Error('Invalid CAN message identifier')
    if (datLen > 64) throw new Error('Invalid CAN payload length')
    if (++count > 500000) throw new Error('This log segment exceeds the CAN viewer memory limit.')
    const id = bus * 0x20000000 + address
    let message = messages.get(id)
    if (!message) {
      if (messages.size >= 4096) throw new Error('This log contains too many CAN message identifiers.')
      message = { key: `${bus}:${address}`, address, bus, samples: [] }
      messages.set(id, message)
    }
    let hex = ''
    for (let j = 0; j < datLen; j++) hex += hexBytes[buf[datStart + j]]
    message.samples.push({ time, hex, valid })
  }
  const noteTime = (time: number) => {
    if (Number.isFinite(time) && time >= 0) first ??= time
  }
  const finish = (truncated: boolean): RouteCanLog => {
    const origin = (cameraOrigin ?? first ?? 0) + clipOffset - segment * 60
    for (const message of messages.values()) {
      const samples = message.samples
      let sorted = true
      let prev = -Infinity
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]
        const t = s.time - origin
        s.time = t
        if (t < prev) sorted = false
        prev = t
      }
      if (!sorted) samples.sort((a, b) => a.time - b.time)
    }
    return { count, fingerprint, truncated, messages: [...messages.values()].sort((a, b) => a.bus - b.bus || a.address - b.address) }
  }
  return { add, addRawFrame, noteTime, finish }
}
