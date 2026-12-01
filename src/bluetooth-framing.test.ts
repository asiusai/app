import { describe, expect, it } from 'bun:test'
import { BLE_FRAME_END, BLE_FRAME_START, BLE_HEADER_BYTES, BLE_PROTOCOL_VERSION, BleFrameAssembler, encodeBleFrames } from './bluetooth-framing.ts'

describe('BLE framing', () => {
  it.each([0, 1, 14, 15, 174, 175, 4096])('round trips %i bytes', (length) => {
    const payload = Uint8Array.from({ length }, (_, index) => index % 251)
    const frames = encodeBleFrames(payload, 20, 42)
    const assembler = new BleFrameAssembler()
    let result: Uint8Array | undefined
    for (const frame of frames) result = assembler.feed(frame)
    expect(result).toEqual(payload)
    expect(frames.every((frame) => frame.byteLength <= 20)).toBe(true)
  })

  it('rejects gaps and discards partial state', () => {
    const frames = encodeBleFrames(new TextEncoder().encode('message long enough for frames'), 14, 7)
    const assembler = new BleFrameAssembler()
    expect(assembler.feed(frames[0])).toBeUndefined()
    expect(() => assembler.feed(frames[2])).toThrow('not contiguous')
    expect(() => assembler.feed(frames[1])).toThrow('no start')
  })

  it('rejects unsupported headers', () => {
    const assembler = new BleFrameAssembler()
    expect(() => assembler.feed(new Uint8Array([1]))).toThrow('shorter')

    const frame = new Uint8Array(BLE_HEADER_BYTES)
    const header = new DataView(frame.buffer)
    header.setUint8(0, BLE_PROTOCOL_VERSION + 1)
    header.setUint8(1, BLE_FRAME_START | BLE_FRAME_END)
    expect(() => assembler.feed(frame)).toThrow('version')
  })
})
