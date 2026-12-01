import { describe, expect, it } from 'bun:test'
import { decodeBleMessage, encodeBleMessage } from './bluetooth-wire'
import { createIdentity, SecureSession } from './device/session'
import fixtures from '../native/android/fixtures/ble-wire.json'

const wrap = (value: Record<string, unknown>) => JSON.stringify({ type: 'peer', from: value.from, to: value.to, payload: JSON.stringify(value) })
const unwrap = (text: string) => JSON.parse(JSON.parse(text).payload)

describe('compact Bluetooth packets', () => {
  it('preserves authenticated handshakes and messages through binary framing', async () => {
    const a = new SecureSession(await createIdentity(new Uint8Array(64).fill(1)), 'bluetooth')
    const b = new SecureSession(await createIdentity(new Uint8Array(64).fill(2)), 'bluetooth')
    const transmit = (wire: Record<string, unknown>) => unwrap(decodeBleMessage(encodeBleMessage(wrap(wire))))
    const hello = await a.begin(b.identity.publicKey)
    expect(encodeBleMessage(wrap(hello))).toHaveLength(6575)
    const welcome = (await b.receive(transmit(hello))).reply!
    expect(encodeBleMessage(wrap(welcome))).toHaveLength(6527)
    await a.receive(transmit(welcome))
    const data = await a.encrypt(b.identity.publicKey, 'status')
    const packet = encodeBleMessage(wrap(data))
    expect(packet.length).toBe(140)
    expect((await b.receive(transmit(data))).text).toBe('status')
    await expect(b.receive(transmit(data))).rejects.toThrow()
    const next = await a.encrypt(b.identity.publicKey, 'next')
    const changed = encodeBleMessage(wrap(next))
    changed[changed.length - 1] ^= 1
    await expect(b.receive(unwrap(decodeBleMessage(changed)))).rejects.toThrow()
    expect((await b.receive(transmit(next))).text).toBe('next')
  })

  it('matches the shared native fixture and rejects truncation, trailing bytes, and legacy envelopes', () => {
    for (const fixture of fixtures) {
      const bytes = new Uint8Array(Buffer.from(fixture.hex, 'hex'))
      expect(encodeBleMessage(fixture.text)).toEqual(bytes)
      expect(encodeBleMessage(decodeBleMessage(bytes))).toEqual(bytes)
      if (bytes[0] !== 0xa7) continue
      const minimum = bytes[1] === 3 ? 134 : bytes.length
      for (let length = 0; length < minimum; length++) expect(() => decodeBleMessage(bytes.slice(0, length))).toThrow()
      if (bytes[1] !== 3) expect(() => decodeBleMessage(new Uint8Array([...bytes, 0]))).toThrow()
      expect(() => decodeBleMessage(new TextEncoder().encode(fixture.text))).toThrow()
    }
    expect(() => decodeBleMessage(new Uint8Array([0xa7, 0]))).toThrow()
  })
})
