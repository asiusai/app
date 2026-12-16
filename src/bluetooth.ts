/// <reference types="web-bluetooth" />
import { BleClient, type BleDevice } from '@capacitor-community/bluetooth-le'
import { BLE_FRAME_START, BLE_HEADER_BYTES, BLE_INITIAL_FRAME_BYTES, BLE_MAX_FRAME_BYTES, BLE_PAIRING_UUID, BLE_RX_UUID, BLE_SERVICE_UUID, BLE_STATUS_UUID, BLE_TX_UUID, BleFrameAssembler, encodeBleFrames } from './bluetooth-framing.ts'
import { BluetoothConnectionError, bluetoothError, pairingModeOffError } from './bluetooth-errors.ts'
import { decodeBleMessage, encodeBleMessage } from './bluetooth-wire.ts'
import { BLUETOOTH_PROTOCOL, DEVICE_TYPE_PREFIX } from './protocols.ts'

const textDecoder = new TextDecoder()
const HELLO_TIMEOUT_MS = 10000
const HELLO_RETRY_MS = 1500
const SYSTEM_PAIRING_TIMEOUT_MS = 60000

export type BluetoothState = {
  kind: 'bluetooth'
  connected: boolean
  connecting: boolean
  peer?: string
  error?: string
  errorDetail?: string
}

type BleHello = {
  type: 'hello'
  v: number
  publicKey: string
  deviceType: string
  name?: string
  maxFrameBytes?: number
}

type AsiusBluetoothClient = Pick<typeof BleClient, 'initialize' | 'disconnect' | 'connect' | 'startNotifications' | 'stopNotifications' | 'read' | 'write' | 'writeWithoutResponse' | 'getDevices' | 'requestDevice'>

export type AsiusBluetoothDependencies = {
  client: AsiusBluetoothClient
  available: () => boolean
  canRestoreDevices: () => boolean
}

const defaultDependencies: AsiusBluetoothDependencies = {
  client: BleClient,
  available: () => typeof navigator !== 'undefined' && typeof navigator.bluetooth?.requestDevice === 'function',
  canRestoreDevices: () => typeof navigator !== 'undefined' && typeof navigator.bluetooth?.getDevices === 'function',
}

const initializePromises = new WeakMap<object, Promise<void>>()
// The plugin retains the browser's BluetoothDevice after selection. Reuse it
// across transport instances: getDevices() is not available in every browser.
const selectedDevices = new WeakMap<object, Map<string, BleDevice>>()
const connectionOwners = new WeakMap<object, Map<string, AsiusBluetoothTransport>>()

const rememberDevice = (client: AsiusBluetoothClient, device: BleDevice) => {
  let devices = selectedDevices.get(client)
  if (!devices) {
    devices = new Map()
    selectedDevices.set(client, devices)
  }
  devices.set(device.deviceId, device)
}

export class BluetoothSelectionRequiredError extends Error {
  constructor() {
    super('Select your device to reconnect Bluetooth.')
  }
}

const initializeBle = (client: AsiusBluetoothClient) => {
  const existing = initializePromises.get(client)
  if (existing) return existing

  const promise = client.initialize().catch((error) => {
    initializePromises.delete(client)
    throw error
  })
  initializePromises.set(client, promise)
  return promise
}

export class AsiusBluetoothTransport {
  readonly kind = 'bluetooth'
  connected = false
  peer?: string
  deviceId?: string
  deviceName?: string
  frameBytes = BLE_INITIAL_FRAME_BYTES
  onstatechange?: (state: BluetoothState) => void

  private assembler = new BleFrameAssembler()
  private awaitingFrameStart = true
  private helloResolve?: (hello: BleHello) => void
  private helloReject?: (error: Error) => void
  private helloTimer?: ReturnType<typeof setTimeout>
  private helloRetryTimer?: ReturnType<typeof setInterval>
  private writeChain: Promise<void> = Promise.resolve()
  private connectionGeneration = 0

  constructor(
    private onmessage: (message: string) => void,
    private dependencies = defaultDependencies,
    private pairing?: { isKnownPeer: (publicKey: string) => boolean },
  ) {}

  static available = defaultDependencies.available

  static canReconnect = (deviceId: string, dependencies = defaultDependencies) => selectedDevices.get(dependencies.client)?.has(deviceId) === true || dependencies.canRestoreDevices()

  private available = () => this.dependencies.available()

  private setState = (state: BluetoothState, error?: string) => {
    this.onstatechange?.({ ...state, kind: this.kind, peer: this.peer, error })
  }

  private clearHello = () => {
    if (this.helloTimer) clearTimeout(this.helloTimer)
    if (this.helloRetryTimer) clearInterval(this.helloRetryTimer)
    this.helloTimer = undefined
    this.helloRetryTimer = undefined
    this.helloResolve = undefined
    this.helloReject = undefined
  }

  private rejectHello = (error: Error) => {
    const reject = this.helloReject
    this.clearHello()
    reject?.(error)
  }

  private onDisconnect = (generation: number) => {
    if (generation !== this.connectionGeneration) return
    this.connectionGeneration++
    this.connected = false
    this.deviceId = undefined
    this.writeChain = Promise.resolve()
    this.assembler.reset()
    this.rejectHello(new Error('Device disconnected during the Bluetooth handshake'))
    this.setState({ kind: this.kind, connected: false, connecting: false, peer: this.peer })
  }

  private receive = (generation: number, value: DataView) => {
    if (generation !== this.connectionGeneration) return
    try {
      // A new subscription can join the device's notification stream halfway
      // through an existing message. Wait for a start frame before assembling.
      if (this.awaitingFrameStart && value.byteLength >= BLE_HEADER_BYTES && !(value.getUint8(1) & BLE_FRAME_START)) return
      this.awaitingFrameStart = false
      const payload = this.assembler.feed(value)
      if (!payload) return
      const text = decodeBleMessage(payload)
      const message = JSON.parse(text)
      if (message?.type === 'hello') {
        const resolve = this.helloResolve
        this.clearHello()
        resolve?.(message as BleHello)
        return
      }
      this.onmessage(text)
    } catch (error) {
      const parsed = error instanceof Error ? error : new Error(String(error))
      this.rejectHello(parsed)
      this.setState({ kind: this.kind, connected: this.connected, connecting: false, peer: this.peer }, parsed.message)
    }
  }

  private writeFrames = async (text: string, initial: boolean, generation: number) => {
    const deviceId = this.deviceId
    if (!deviceId || generation !== this.connectionGeneration) return false
    const frameBytes = initial ? BLE_INITIAL_FRAME_BYTES : this.frameBytes
    for (const frame of encodeBleFrames(encodeBleMessage(text), frameBytes)) {
      if (generation !== this.connectionGeneration || this.deviceId !== deviceId) return false
      await this.gattOperation(() => initial
        ? this.dependencies.client.write(deviceId, BLE_SERVICE_UUID, BLE_RX_UUID, frame, { timeout: SYSTEM_PAIRING_TIMEOUT_MS })
        : this.dependencies.client.writeWithoutResponse(deviceId, BLE_SERVICE_UUID, BLE_RX_UUID, frame, { timeout: 10000 }), generation)
    }
    return true
  }

  private write = (text: string, initial = false, generation = this.connectionGeneration) => {
    // Serialize whole messages, including hello retries. A reply can arrive
    // before the final GATT write settles; application traffic must still wait.
    const attempt = this.writeChain.then(() => this.writeFrames(text, initial, generation))
    this.writeChain = attempt.then(
      () => undefined,
      () => undefined,
    )
    return attempt
  }

  private gattOperation = async <T>(operation: () => Promise<T>, generation: number): Promise<T> => {
    const deadline = performance.now() + 2500
    for (;;) {
      if (generation !== this.connectionGeneration) throw new Error('Bluetooth connection closed')
      try {
        return await operation()
      } catch (error) {
        // BlueZ/Chromium can still be finishing a prior ATT operation after
        // its JS promise settles. Retry only an explicit busy rejection, for
        // which this frame has not been accepted; other failures are not safe
        // to replay as they could duplicate a partially sent message.
        if (!/GATT operation already in progress/i.test(error instanceof Error ? error.message : String(error)) || performance.now() >= deadline) throw error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }

  private connectDevice = async (device: BleDevice) => {
    let owners = connectionOwners.get(this.dependencies.client)
    if (!owners) {
      owners = new Map()
      connectionOwners.set(this.dependencies.client, owners)
    }
    const previous = owners.get(device.deviceId)
    if (previous) await previous.close()
    owners.set(device.deviceId, this)
    const generation = ++this.connectionGeneration
    this.deviceId = device.deviceId
    this.deviceName = device.name
    this.peer = undefined
    this.connected = false
    this.frameBytes = BLE_INITIAL_FRAME_BYTES
    this.writeChain = Promise.resolve()
    this.assembler.reset()
    this.awaitingFrameStart = true
    this.clearHello()
    this.setState({ kind: this.kind, connected: false, connecting: true })
    let phase = 'connecting to the device'
    let pairingMode: boolean | undefined

    try {
      for (let attempt = 0; ; attempt++) {
        if (generation !== this.connectionGeneration) throw new Error('Bluetooth connection closed')
        try {
          await this.dependencies.client.connect(device.deviceId, () => this.onDisconnect(generation), { timeout: 15000 })
          break
        } catch (error) {
          // BlueZ can miss the first connection after a controller restart.
          // Retry only this pre-handshake failure; no app command was sent.
          if (attempt >= 2 || !/Connection attempt failed/i.test(error instanceof Error ? error.message : String(error))) {
            throw error
          }
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      }
      phase = 'checking device pairing mode'
      const statusValue = await this.gattOperation(() => this.dependencies.client.read(device.deviceId, BLE_SERVICE_UUID, BLE_STATUS_UUID, { timeout: 10000 }), generation)
      const status = JSON.parse(textDecoder.decode(statusValue))
      if (status.v !== BLUETOOTH_PROTOCOL || typeof status.pairingMode !== 'boolean' || typeof status.publicKey !== 'string' || !status.publicKey)
        throw new BluetoothConnectionError('The device returned an invalid Bluetooth status. Update its software and try again.')
      pairingMode = status.pairingMode
      if (this.pairing && !this.pairing.isKnownPeer(status.publicKey) && !pairingMode) throw pairingModeOffError()
      phase = 'securing the Bluetooth connection'
      const secured = await this.gattOperation(() => this.dependencies.client.read(device.deviceId, BLE_SERVICE_UUID, BLE_RX_UUID, { timeout: SYSTEM_PAIRING_TIMEOUT_MS }), generation)
      if (secured.byteLength !== 1 || secured.getUint8(0) !== 1) throw new Error('Invalid Bluetooth security status')
      phase = 'enabling Bluetooth notifications'
      await this.gattOperation(
        () =>
          this.dependencies.client.startNotifications(device.deviceId, BLE_SERVICE_UUID, BLE_TX_UUID, (value) => this.receive(generation, value), {
            timeout: SYSTEM_PAIRING_TIMEOUT_MS,
          }),
        generation,
      )

      const hello = new Promise<BleHello>((resolve, reject) => {
        this.helloResolve = resolve
        this.helloReject = reject
      })
      phase = 'sending the Bluetooth handshake'
      const helloMessage = JSON.stringify({ type: 'hello', v: BLUETOOTH_PROTOCOL, maxFrameBytes: BLE_MAX_FRAME_BYTES })
      const firstWrite = this.write(helloMessage, true, generation).then((sent) => {
        if (!sent) throw new Error('Device disconnected during the Bluetooth handshake')
        if (generation !== this.connectionGeneration || !this.helloResolve) return
        // An encrypted write can wait for the system's Pair / Confirm dialog.
        // Start the reply deadline only after the complete hello was sent.
        this.helloTimer = setTimeout(() => this.rejectHello(new Error('Device did not answer the Bluetooth handshake')), HELLO_TIMEOUT_MS)
        let retryInFlight = false
        this.helloRetryTimer = setInterval(() => {
          if (!this.helloResolve || retryInFlight || generation !== this.connectionGeneration) return
          retryInFlight = true
          void this.write(helloMessage, true, generation)
            .catch(() => {})
            .finally(() => {
              retryInFlight = false
            })
        }, HELLO_RETRY_MS)
        phase = 'waiting for the Bluetooth handshake'
      })
      // Observe the reply and write together, including errors before the first
      // write completes. Otherwise closing after a GATT error rejects an
      // unobserved hello promise and the pairing UI can lose the failure.
      const [response] = await Promise.all([hello, firstWrite])
      if (response.v !== BLUETOOTH_PROTOCOL || !response.deviceType.startsWith(DEVICE_TYPE_PREFIX)) throw new Error('Selected device does not support Asius Bluetooth')
      if (!response.publicKey) throw new Error('Device Bluetooth identity is missing')
      if (response.publicKey !== status.publicKey) throw new BluetoothConnectionError('The Bluetooth device identity changed during connection. Select the device again.')
      if (generation !== this.connectionGeneration) throw new Error('Device disconnected during the Bluetooth handshake')

      this.peer = response.publicKey
      this.frameBytes = Math.max(BLE_INITIAL_FRAME_BYTES, Math.min(BLE_MAX_FRAME_BYTES, response.maxFrameBytes ?? BLE_INITIAL_FRAME_BYTES))
      this.connected = true
      this.setState({ kind: this.kind, connected: true, connecting: false, peer: this.peer })
      return response
    } catch (error) {
      await this.close()
      const failure = bluetoothError(error, phase, pairingMode)
      this.setState({ kind: this.kind, connected: false, connecting: false, errorDetail: failure.detail }, failure.message)
      throw failure
    } finally {
      this.clearHello()
    }
  }

  pick = async () => {
    if (!this.available()) throw new Error('Bluetooth is not available in this browser')
    await initializeBle(this.dependencies.client)
    const device = await this.dependencies.client.requestDevice({
      services: this.pairing ? [BLE_PAIRING_UUID] : [BLE_SERVICE_UUID, BLE_PAIRING_UUID],
      optionalServices: [BLE_SERVICE_UUID],
    })
    rememberDevice(this.dependencies.client, device)
    return this.connectDevice(device)
  }

  reconnect = async (deviceId: string) => {
    if (!this.available()) throw new Error('Bluetooth is not available in this browser')
    await initializeBle(this.dependencies.client)
    let device = selectedDevices.get(this.dependencies.client)?.get(deviceId)
    if (!device) {
      if (!this.dependencies.canRestoreDevices()) throw new BluetoothSelectionRequiredError()
      const devices = await this.dependencies.client.getDevices([deviceId])
      if (!devices[0]) throw new BluetoothSelectionRequiredError()
      device = devices[0]
      rememberDevice(this.dependencies.client, device)
    }
    return this.connectDevice(device)
  }

  send = async (message: string) => {
    if (!this.connected) return false
    const generation = this.connectionGeneration
    try {
      return await this.write(message, false, generation)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.setState({ kind: this.kind, connected: this.connected, connecting: false, peer: this.peer }, message)
      return false
    }
  }

  close = async () => {
    const deviceId = this.deviceId
    this.connectionGeneration++
    this.connected = false
    this.deviceId = undefined
    this.writeChain = Promise.resolve()
    this.assembler.reset()
    this.rejectHello(new Error('Bluetooth connection closed'))
    if (deviceId) {
      await this.dependencies.client.stopNotifications(deviceId, BLE_SERVICE_UUID, BLE_TX_UUID).catch(() => {})
      await this.dependencies.client.disconnect(deviceId).catch(() => {})
      const owners = connectionOwners.get(this.dependencies.client)
      if (owners?.get(deviceId) === this) owners.delete(deviceId)
    }
    this.setState({ kind: this.kind, connected: false, connecting: false, peer: this.peer })
  }
}
