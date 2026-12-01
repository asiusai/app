export const BLE_SERVICE_UUID = '84a48ccf-5c26-56f7-91b8-5c39abd40cb9'
export const BLE_PAIRING_UUID = '49898f6f-f19b-51a5-bbf6-9e41be3161a9'
export const BLE_RX_UUID = '756e901e-4d8e-53ca-a196-41927498a27d'
export const BLE_TX_UUID = '6871393b-21dc-5830-b5b1-0debe5fd29c8'
export const BLE_STATUS_UUID = '0673914b-aee6-53b5-bb41-53674b7f9510'

export const BLE_PROTOCOL_VERSION = 1
export const BLE_FRAME_START = 1
export const BLE_FRAME_END = 2
export const BLE_HEADER_BYTES = 6
export const BLE_INITIAL_FRAME_BYTES = 20
export const BLE_MAX_FRAME_BYTES = 180
export const BLE_MAX_MESSAGE_BYTES = 256 * 1024

type PartialMessage = {
  messageId: number
  nextSequence: number
  parts: Uint8Array[]
  length: number
}

const exactBytes = (view: DataView | Uint8Array) => new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))

export const encodeBleFrames = (payload: Uint8Array, frameBytes = BLE_MAX_FRAME_BYTES, messageId = crypto.getRandomValues(new Uint16Array(1))[0]) => {
  if (frameBytes <= BLE_HEADER_BYTES) throw new Error('BLE frame size is too small')
  if (payload.byteLength > BLE_MAX_MESSAGE_BYTES) throw new Error('BLE message is too large')

  const chunkBytes = frameBytes - BLE_HEADER_BYTES
  const count = Math.max(1, Math.ceil(payload.byteLength / chunkBytes))
  if (count >= 65536) throw new Error('BLE message requires too many frames')

  return Array.from({ length: count }, (_, sequence) => {
    const start = sequence * chunkBytes
    const chunk = payload.slice(start, start + chunkBytes)
    const frame = new Uint8Array(BLE_HEADER_BYTES + chunk.byteLength)
    const header = new DataView(frame.buffer)
    const flags = (sequence === 0 ? BLE_FRAME_START : 0) | (sequence === count - 1 ? BLE_FRAME_END : 0)
    header.setUint8(0, BLE_PROTOCOL_VERSION)
    header.setUint8(1, flags)
    header.setUint16(2, messageId)
    header.setUint16(4, sequence)
    frame.set(chunk, BLE_HEADER_BYTES)
    return new DataView(frame.buffer)
  })
}

export class BleFrameAssembler {
  private partial?: PartialMessage

  reset = () => {
    this.partial = undefined
  }

  feed = (value: DataView | Uint8Array) => {
    const frame = exactBytes(value)
    if (frame.byteLength < BLE_HEADER_BYTES) throw new Error('BLE frame is shorter than its header')

    const header = new DataView(frame.buffer)
    const version = header.getUint8(0)
    const flags = header.getUint8(1)
    const messageId = header.getUint16(2)
    const sequence = header.getUint16(4)
    if (version !== BLE_PROTOCOL_VERSION) throw new Error('Unsupported BLE frame version')
    if (flags & ~(BLE_FRAME_START | BLE_FRAME_END)) throw new Error('Unsupported BLE frame flags')

    if (flags & BLE_FRAME_START) {
      if (sequence !== 0) throw new Error('First BLE frame sequence must be zero')
      this.partial = { messageId, nextSequence: 0, parts: [], length: 0 }
    }
    if (!this.partial) throw new Error('BLE continuation frame has no start')
    if (this.partial.messageId !== messageId || this.partial.nextSequence !== sequence) {
      this.reset()
      throw new Error('BLE frame sequence is not contiguous')
    }

    const chunk = frame.slice(BLE_HEADER_BYTES)
    this.partial.parts.push(chunk)
    this.partial.length += chunk.byteLength
    this.partial.nextSequence++
    if (this.partial.length > BLE_MAX_MESSAGE_BYTES) {
      this.reset()
      throw new Error('BLE message is too large')
    }
    if (!(flags & BLE_FRAME_END)) return undefined

    const message = new Uint8Array(this.partial.length)
    let offset = 0
    for (const part of this.partial.parts) {
      message.set(part, offset)
      offset += part.byteLength
    }
    this.reset()
    return message
  }
}
