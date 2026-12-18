import type { RouteCanLog } from '../route-can-data.ts'

/** Replay the captured bus with contiguous packets and an acknowledgement window. */
export class DemoCan {
  private frames: { time: number; valid: boolean; address: number; src: number; dat: string }[]
  private cursor = 0
  private cycle = 0
  private sequence = 0
  private acknowledged = 0
  private duration: number
  constructor(log: RouteCanLog) {
    this.frames = log.messages
      .flatMap((message) =>
        message.samples.map((sample) => ({ time: sample.time, valid: sample.valid, address: message.address, src: message.bus, dat: btoa(String.fromCharCode(...(sample.hex.match(/../g) ?? []).map((byte) => parseInt(byte, 16)))) })),
      )
      .sort((a, b) => a.time - b.time)
    if (!this.frames.length) throw new Error('The demo recording contains no CAN messages')
    const origin = this.frames[0].time
    for (const frame of this.frames) frame.time -= origin
    this.duration = this.frames.at(-1)!.time + 0.01
  }
  ack(sequence: number) {
    if (!Number.isInteger(sequence) || sequence < this.acknowledged || sequence > this.sequence) throw new Error('Invalid CAN acknowledgement')
    this.acknowledged = sequence
  }
  next(elapsed: number) {
    if (this.sequence - this.acknowledged >= 8) return
    const first = this.frames[this.cursor]
    const time = this.cycle * this.duration + first.time
    if (time > elapsed) return
    const data = []
    while (this.cursor < this.frames.length && data.length < 256) {
      const frame = this.frames[this.cursor]
      if (frame.time !== first.time || frame.valid !== first.valid) break
      data.push({ address: frame.address, src: frame.src, dat: frame.dat })
      this.cursor++
    }
    if (this.cursor === this.frames.length) {
      this.cursor = 0
      this.cycle++
    }
    return { type: 'can', encoding: 'base64', sequence: ++this.sequence, valid: first.valid, logMonoTime: String(Math.round((1 + time) * 1e9)), data }
  }
}
