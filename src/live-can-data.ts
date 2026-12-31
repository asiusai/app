import { parseCanPacket } from './cabana-data.ts'
import { canSampleIndex, type RouteCanMessage } from './route-can-data.ts'

export const LIVE_CAN_HISTORY_SECONDS = 60
const MAX_FRAMES = 500_000
const MAX_MESSAGES = 4096
const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0').toUpperCase())
export type LiveCanSnapshot = { messages: RouteCanMessage[]; time: number; count: number; catalogVersion: number }

// Keep complete packets in receive order. Only the displayed history expires.
export class LiveCanData {
  private messages = new Map<string, RouteCanMessage>()
  private sequence = 0
  private epoch?: bigint
  private timestamp = 0n
  private lastPruned = -Infinity
  private count = 0
  catalogVersion = 0
  time = 0

  receive(value: unknown) {
    const packet = parseCanPacket(value)
    if (packet.sequence !== this.sequence + 1) throw new Error('CAN packet gap detected. Reconnect to start a new live session.')
    const timestamp = BigInt(packet.logMonoTime)
    if (timestamp < this.timestamp) throw new Error('CAN timestamps moved backwards. Reconnect to start a new live session.')
    const frames = packet.data.map((frame) => {
      if (!frame || !Number.isInteger(frame.src) || frame.src < 0 || frame.src > 255 || !Number.isInteger(frame.address) || frame.address < 0 || frame.address > 0x1fffffff || typeof frame.dat !== 'string')
        throw new Error('Invalid CAN message identifier or payload.')
      const binary = atob(frame.dat)
      if (binary.length > 64) throw new Error('CAN payload exceeds 64 bytes.')
      let hex = ''
      for (let i = 0; i < binary.length; i++) hex += hexBytes[binary.charCodeAt(i)]
      return { key: `${frame.src}:${frame.address}`, address: frame.address, bus: frame.src, hex }
    })
    const time = Number(timestamp - (this.epoch ?? timestamp)) / 1e9
    this.prune(time)
    let addedKeys = 0
    let unseen: Set<string> | undefined
    for (const frame of frames) {
      if (!this.messages.has(frame.key)) {
        unseen ??= new Set()
        if (!unseen.has(frame.key)) {
          unseen.add(frame.key)
          addedKeys++
        }
      }
    }
    if (this.messages.size + addedKeys > MAX_MESSAGES || this.count + frames.length > MAX_FRAMES) throw new Error('Live CAN history reached its memory limit. Reconnect to continue.')
    this.epoch ??= timestamp
    this.timestamp = timestamp
    this.time = time
    this.sequence = packet.sequence
    for (const frame of frames) {
      let message = this.messages.get(frame.key)
      if (!message) {
        message = { key: frame.key, address: frame.address, bus: frame.bus, samples: [] }
        this.messages.set(frame.key, message)
        this.catalogVersion++
      }
      message.samples.push({ time, hex: frame.hex, valid: packet.valid })
      this.count++
    }
  }

  private prune(time: number) {
    if (time - this.lastPruned < 1) return
    this.lastPruned = time
    const cutoff = time - LIVE_CAN_HISTORY_SECONDS
    for (const [key, message] of this.messages) {
      const end = canSampleIndex(message.samples, cutoff - 1e-9) + 1
      if (!end) continue
      if (end === message.samples.length) {
        this.messages.delete(key)
        this.catalogVersion++
      } else if (end >= 256) {
        message.samples = message.samples.slice(end)
        message.pruned = (message.pruned ?? 0) + end
      } else continue
      this.count -= end
    }
  }

  snapshot(time = this.time): LiveCanSnapshot {
    this.prune(time)
    return { messages: [...this.messages.values()], time, count: this.count, catalogVersion: this.catalogVersion }
  }
}

// Pausing freezes the visible history while the bounded receiver continues.
export function freezeCanSnapshot(snapshot: LiveCanSnapshot): LiveCanSnapshot {
  return { ...snapshot, messages: snapshot.messages.map((message) => ({ ...message, samples: message.samples.slice() })) }
}
