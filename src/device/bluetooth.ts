import { type Identity } from './session.ts'
import { TransportClient } from './transport.ts'
import { parseJSON } from './helpers.ts'

export type BluetoothTransport = {
  connected: boolean
  peer?: string
  deviceId?: string
  deviceName?: string
  onstatechange?: (state: { kind: 'bluetooth'; connected: boolean; connecting: boolean; peer?: string; error?: string }) => void
  pick(): Promise<{ publicKey: string }>
  reconnect(deviceId: string): Promise<{ publicKey: string }>
  send(message: string): Promise<boolean>
  close(): void | Promise<void>
}

export type BluetoothTransportFactory = (receive: (message: string) => void) => BluetoothTransport

export class BluetoothClient extends TransportClient {
  readonly transport: BluetoothTransport

  constructor(identity: Identity, createTransport: BluetoothTransportFactory) {
    super(identity, 'bluetooth')
    this.transport = createTransport((message) => {
      // BlueZ notifications reach all subscribed phones. Ignore other recipients.
      const envelope = parseJSON(message)
      if (envelope?.type === 'peer' && envelope.to !== this.publicKey) return
      void this.receive(message)
    })
  }

  get connected() {
    return this.transport.connected
  }

  get peer() {
    return this.transport.peer
  }

  get deviceId() {
    return this.transport.deviceId
  }

  get deviceName() {
    return this.transport.deviceName
  }

  pick = async () => {
    this.resetSession()
    return (await this.transport.pick()).publicKey
  }
  reconnect = async (deviceId: string) => {
    this.resetSession()
    return (await this.transport.reconnect(deviceId)).publicKey
  }
  disconnected = () => this.resetSession()
  protected sendRaw = (message: string) => this.transport.send(message)
  close = () => {
    this.resetSession()
    return this.transport.close()
  }
}
