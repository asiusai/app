import { expect, test } from 'bun:test'
import { BluetoothClient, type BluetoothTransport } from '../bluetooth.ts'
import { Message } from '../helpers.ts'
import { createIdentity, SecureSession } from '../session.ts'
import { deviceRpc } from '../rpc.ts'

test('calls device methods through Bluetooth', async () => {
  const app = await createIdentity()
  const device = await createIdentity()

  const session = new SecureSession(device, 'bluetooth')
  const client = new BluetoothClient(app, (receive) => {
    const transport: BluetoothTransport = {
      connected: true,
      peer: device.publicKey,
      pick: async () => ({ publicKey: device.publicKey }),
      reconnect: async () => ({ publicKey: device.publicKey }),
      send: async (text) => {
        const message = Message.parse(JSON.parse(text))
        if (message.type !== 'peer') return false

        const result = await session.receive(JSON.parse(message.payload))
        const deliver = (wire: unknown) => queueMicrotask(() => receive(JSON.stringify({ type: 'peer', from: device.publicKey, to: app.publicKey, payload: JSON.stringify(wire) })))
        if (result.reply) deliver(result.reply)
        if (result.text) {
          const request = JSON.parse(result.text)
          deliver(await session.encrypt(app.publicKey, JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.params.message })))
        }
        return true
      },
      close: () => {
        transport.connected = false
      },
    }
    return transport
  })

  const api = deviceRpc(client, device.publicKey)
  expect(await api.call('echo', { message: 'hello' })).toBe('hello')
  api.close()
  await client.close()
  expect(client.connected).toBe(false)
})

test('shared GATT notifications for another phone do not reach decryption or errors', async () => {
  let deliver!: (text: string) => void
  const identity = await createIdentity(),
    other = await createIdentity()
  const client = new BluetoothClient(identity, (receive) => {
    deliver = receive
    return { connected: true, peer: other.publicKey, pick: async () => ({ publicKey: other.publicKey }), reconnect: async () => ({ publicKey: other.publicKey }), send: async () => true, close: () => {} }
  })
  const errors: string[] = []
  client.onerror = (error) => errors.push(error)
  deliver(JSON.stringify({ type: 'peer', from: other.publicKey, to: other.publicKey, payload: 'not this phone' }))
  await Bun.sleep(0)
  expect(errors).toEqual([])
  await client.close()
})
