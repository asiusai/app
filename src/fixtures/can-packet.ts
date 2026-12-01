import { Message, Uint64 } from 'capnp-ts'
import { Event } from '../log-reader/capnp/log.capnp.ts'
import type { CanPacket } from '../cabana-data.ts'

export function encodeCanPacket(packet: CanPacket): ArrayBuffer {
  const message = new Message()
  const event = message.initRoot(Event)
  event.setLogMonoTime(Uint64.fromHexString(BigInt(packet.logMonoTime).toString(16)))
  // The generated setter writes the raw bit; valid defaults to true on the wire.
  event.setValid(!packet.valid)
  const frames = event.initCan(packet.data.length)
  packet.data.forEach((frame, index) => {
    const message = frames.get(index)
    message.setAddress(frame.address)
    message.setSrc(frame.src)
    const bytes = Uint8Array.from(atob(frame.dat), (character) => character.charCodeAt(0))
    message.initDat(bytes.length).copyBuffer(bytes)
  })
  return message.toArrayBuffer()
}
