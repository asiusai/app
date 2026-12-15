import { describe, expect, it } from 'bun:test'
import { BleFrameAssembler, BLE_MAX_FRAME_BYTES, BLE_PAIRING_UUID, BLE_RX_UUID, BLE_SERVICE_UUID, encodeBleFrames } from './bluetooth-framing.ts'
import { AsiusBluetoothTransport, BluetoothSelectionRequiredError, type AsiusBluetoothDependencies } from './bluetooth.ts'

import wireFixtures from '../native/android/fixtures/ble-wire.json'

const applicationMessage = wireFixtures.at(-1)!.text
const textEncoder = new TextEncoder()

const createHarness = (deviceType = 'asius-v0') => {
  let secured = false
  let notify: ((value: DataView) => void) | undefined
  let disconnectCallback: (() => void) | undefined
  let selectionOptions: Parameters<AsiusBluetoothDependencies['client']['requestDevice']>[0]
  let failApplicationWrites = 0
  let dropHelloResponses = 0
  const subscriptionFrames: DataView[] = []
  const calls: string[] = []
  const status = { v: 1, publicKey: '21111111111111111111111111111111111111111111', pairingMode: true }
  const assembler = new BleFrameAssembler()
  const client: AsiusBluetoothDependencies['client'] = {
    initialize: async () => {},
    disconnect: async () => {
      calls.push('disconnect')
    },
    connect: async (_deviceId, onDisconnect) => {
      calls.push('connect')
      disconnectCallback = () => onDisconnect?.(_deviceId)
    },
    startNotifications: async (_deviceId, _service, _characteristic, callback) => {
      if (!secured) throw new Error('Notifications started before the secure link was ready')
      notify = callback
      for (const frame of subscriptionFrames) callback(frame)
    },
    stopNotifications: async () => {},
    read: async (_device, _service, characteristic) => {
      if (characteristic === BLE_RX_UUID) {
        secured = true
        return new DataView(new Uint8Array([1]).buffer)
      }
      return new DataView(textEncoder.encode(JSON.stringify(status)).buffer)
    },
    write: async (_deviceId, _service, _characteristic, frame) => {
      const payload = assembler.feed(frame)
      if (!payload) return
      const text = new TextDecoder().decode(payload)
      if (text.startsWith('{') && JSON.parse(text).type === 'hello') {
        if (dropHelloResponses > 0) {
          dropHelloResponses--
          return
        }
        const response = {
          type: 'hello',
          v: 1,
          publicKey: '21111111111111111111111111111111111111111111',
          deviceType,
          maxFrameBytes: BLE_MAX_FRAME_BYTES,
        }
        queueMicrotask(() => {
          for (const responseFrame of encodeBleFrames(textEncoder.encode(JSON.stringify(response)), 20, 7)) notify?.(responseFrame)
        })
      } else if (failApplicationWrites > 0) {
        failApplicationWrites--
        throw new Error('GATT write failed')
      }
    },
    writeWithoutResponse: async (...args) => client.write(...args),
    getDevices: async (deviceIds) => deviceIds.map((deviceId) => ({ deviceId })),
    requestDevice: async (options) => {
      selectionOptions = options
      return { deviceId: 'picked-device' }
    },
  } satisfies AsiusBluetoothDependencies['client']
  const dependencies: AsiusBluetoothDependencies = {
    client,
    available: () => true,
    canRestoreDevices: () => true,
  }
  return {
    calls,
    status,
    dependencies,
    subscriptionFrames,
    disconnect: () => disconnectCallback?.(),
    getSelectionOptions: () => selectionOptions,
    failNextApplicationWrite: () => {
      failApplicationWrites++
    },
    dropNextHelloResponse: () => {
      dropHelloResponses++
    },
  }
}

describe('AsiusBluetoothTransport', () => {
  it('shows only pairing advertisements for new devices while permitting saved-device reselection', async () => {
    for (const pairing of [true, false]) {
      const harness = createHarness()
      const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies, pairing ? { isKnownPeer: () => false } : undefined)
      try {
        await transport.pick()
        expect(harness.getSelectionOptions()).toMatchObject({
          services: pairing ? [BLE_PAIRING_UUID] : [BLE_SERVICE_UUID, BLE_PAIRING_UUID],
          optionalServices: [BLE_SERVICE_UUID],
        })
      } finally {
        await transport.close()
      }
    }
  })
  it('retries a transient browser connection failure before sending the handshake', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness('asius-v0')
    const connect = harness.dependencies.client.connect
    let attempts = 0
    harness.dependencies.client.connect = async (...args) => {
      if (++attempts < 3) throw new Error('Connection Error: Connection attempt failed.')
      return connect(...args)
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await transport.reconnect('device-1')
      expect(transport.connected).toBe(true)
      expect(attempts).toBe(3)
    } finally {
      await transport.close()
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('does not retry a rejected browser connection', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    let attempts = 0
    harness.dependencies.client.connect = async () => {
      attempts++
      throw new Error('User denied permission')
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await expect(transport.reconnect('device-1')).rejects.toThrow()
      expect(attempts).toBe(1)
    } finally {
      await transport.close()
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('connects to the Asius v0', async () => {
    const harness = createHarness('asius-v0')
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    await transport.pick()
    expect(transport.connected).toBe(true)
    await transport.close()
  })

  it.each(['unknown', 'tici', 'tizi', 'mici'])('rejects the unsupported device type %s', async (deviceType) => {
    const harness = createHarness(deviceType)
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    await expect(transport.pick()).rejects.toThrow('does not support Asius Bluetooth')
    expect(transport.connected).toBe(false)
  })

  it('reports inactive pairing mode before encrypted writes or system pairing prompts', async () => {
    const harness = createHarness()
    harness.status.pairingMode = false
    let writes = 0
    harness.dependencies.client.write = async () => {
      writes++
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies, { isKnownPeer: () => false })
    await expect(transport.pick()).rejects.toThrow('Device pairing mode is off. Hold the device button for 3 seconds')
    expect(writes).toBe(0)
    expect(transport.connected).toBe(false)
  })

  it('allows an already saved app to reconnect with pairing mode off', async () => {
    const harness = createHarness()
    harness.status.pairingMode = false
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies, { isKnownPeer: (peer) => peer === harness.status.publicKey })
    try {
      await transport.pick()
      expect(transport.connected).toBe(true)
    } finally {
      await transport.close()
    }
  })

  it('explains a rejected system pairing prompt without calling it a missing handshake', async () => {
    const harness = createHarness()
    harness.dependencies.client.write = async () => {
      throw new Error('GATT Error: Not paired.')
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    const error = await transport.pick().catch((error) => error)
    expect(error.message).toContain('System Bluetooth pairing was not completed')
    expect(error.message).toContain('hold the device button for 3 seconds within 30 seconds')
    expect(error.message).toContain('within 30 seconds')
    expect(error.detail).toBe('sending the Bluetooth handshake: GATT Error: Not paired.')
  })

  it('waits for system pairing approval before starting the handshake reply deadline', async () => {
    const harness = createHarness()
    const write = harness.dependencies.client.write
    let first = true
    harness.dependencies.client.write = async (...args) => {
      if (first) {
        first = false
        expect(args[4]?.timeout).toBe(60000)
        await new Promise((resolve) => setTimeout(resolve, 10500))
      }
      return write(...args)
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await transport.pick()
      expect(transport.connected).toBe(true)
    } finally {
      await transport.close()
    }
  }, 15000)

  it('does not race a web connect against an unnecessary disconnect', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)

    await transport.reconnect('device-1')

    expect(harness.calls).toEqual(['connect'])
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
  })

  it('recovers its ordered write queue after a failed GATT write', async () => {
    const harness = createHarness()
    const received: string[] = []
    const transport = new AsiusBluetoothTransport((message) => received.push(message), harness.dependencies)
    await transport.reconnect('device-1')

    harness.failNextApplicationWrite()
    await expect(transport.send(applicationMessage)).resolves.toBe(false)
    await expect(transport.send(applicationMessage)).resolves.toBe(true)
    expect(transport.connected).toBe(true)
    expect(received).toEqual([])
  })

  it('reconnects a picked web device across transports without getDevices support', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    harness.dependencies.canRestoreDevices = () => false
    harness.dependencies.client.getDevices = async () => {
      throw new Error('getDevices is not available')
    }
    const first = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    const next = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      expect(AsiusBluetoothTransport.canReconnect('picked-device', harness.dependencies)).toBe(false)
      await first.pick()
      harness.disconnect()
      expect(AsiusBluetoothTransport.canReconnect('picked-device', harness.dependencies)).toBe(true)
      await next.reconnect('picked-device')
      expect(next.connected).toBe(true)
    } finally {
      await first.close()
      await next.close()
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('requires selection after a fresh web session when saved devices cannot be restored', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    harness.dependencies.canRestoreDevices = () => false
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await expect(transport.reconnect('saved-device')).rejects.toBeInstanceOf(BluetoothSelectionRequiredError)
      expect(harness.calls).toEqual([])
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('restores a permitted web device after a reload when getDevices is available', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    const restored: string[][] = []
    harness.dependencies.client.getDevices = async (deviceIds) => {
      restored.push(deviceIds)
      return deviceIds.map((deviceId) => ({ deviceId }))
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await transport.reconnect('saved-device')
      expect(transport.connected).toBe(true)
      expect(restored).toEqual([['saved-device']])
    } finally {
      await transport.close()
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('reports an initial GATT write failure and can retry the handshake', async () => {
    const harness = createHarness()
    const write = harness.dependencies.client.write
    let fail = true
    harness.dependencies.client.write = async (...args) => {
      if (fail) {
        fail = false
        throw new Error('GATT write failed')
      }
      return write(...args)
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)

    const failure = await transport.reconnect('device-1').catch((error) => error)
    expect(failure.message).toContain('hold the device button for 3 seconds within 30 seconds')
    expect(failure.detail).toBe('sending the Bluetooth handshake: GATT write failed')
    expect(transport.connected).toBe(false)
    await transport.reconnect('device-1')
    expect(transport.connected).toBe(true)
    await transport.close()
  })

  it('retries busy GATT rejections without losing or repeating accepted hello frames', async () => {
    const harness = createHarness()
    const write = harness.dependencies.client.write
    const accepted: number[] = []
    let busy = 2
    harness.dependencies.client.write = async (...args) => {
      if (busy-- > 0) throw new Error('GATT operation already in progress.')
      accepted.push(args[3].getUint16(4))
      return write(...args)
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await transport.reconnect('device-1')
      expect(transport.connected).toBe(true)
      expect(accepted).toEqual([0, 1, 2])
    } finally {
      await transport.close()
    }
  })

  it('stops retrying a busy operation after the connection is closed', async () => {
    const harness = createHarness()
    let attempts = 0
    harness.dependencies.client.write = async () => {
      attempts++
      throw new Error('GATT operation already in progress.')
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    const connecting = transport.reconnect('device-1')
    const failed = connecting.then(
      () => undefined,
      (error: Error) => error,
    )
    while (!attempts) await new Promise((resolve) => setTimeout(resolve, 5))
    await transport.close()
    expect((await failed)?.message).toContain('Bluetooth connection closed')
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(attempts).toBe(1)
  })

  it('closes an existing connection before connecting another transport to the same device', async () => {
    const previousNavigator = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice() {} } } })
    const harness = createHarness()
    const first = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    const next = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await first.reconnect('device-1')
      await next.reconnect('device-1')
      expect(harness.calls).toEqual(['connect', 'disconnect', 'connect'])
      expect(first.connected).toBe(false)
      expect(next.connected).toBe(true)
      await first.close()
      expect(harness.calls).toEqual(['connect', 'disconnect', 'connect'])
    } finally {
      await next.close()
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator })
    }
  })

  it('joins an existing notification stream without treating its trailing frames as a failed handshake', async () => {
    const harness = createHarness()
    harness.subscriptionFrames.push(...encodeBleFrames(textEncoder.encode('previous telemetry message'), 20, 9).slice(1))
    const errors: string[] = []
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    transport.onstatechange = (state) => {
      if (state.error) errors.push(state.error)
    }
    try {
      await transport.reconnect('device-1')
      expect(transport.connected).toBe(true)
      expect(errors).toEqual([])
      await transport.close()
      await transport.reconnect('device-1')
      expect(transport.connected).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await transport.close()
    }
  })

  it('does not interleave slow hello retries after a lost response', async () => {
    const harness = createHarness()
    harness.dropNextHelloResponse()
    const write = harness.dependencies.client.write
    let activeWrites = 0
    let maxActiveWrites = 0
    harness.dependencies.client.write = async (...args) => {
      activeWrites++
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites)
      try {
        await new Promise((resolve) => setTimeout(resolve, 750))
        return await write(...args)
      } finally {
        activeWrites--
      }
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)

    try {
      await transport.reconnect('device-1')
      expect(transport.connected).toBe(true)
      expect(maxActiveWrites).toBe(1)
    } finally {
      await transport.close()
    }
  }, 12000)

  it('waits for the last hello retry write to settle before sending application traffic', async () => {
    const harness = createHarness()
    harness.dropNextHelloResponse()
    const write = harness.dependencies.client.write
    let active = 0
    let maxActive = 0
    harness.dependencies.client.write = async (...args) => {
      active++
      maxActive = Math.max(maxActive, active)
      try {
        await write(...args)
        // Notification callbacks may fire before this GATT promise resolves.
        await new Promise((resolve) => setTimeout(resolve, 50))
      } finally {
        active--
      }
    }
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    try {
      await transport.reconnect('device-1')
      expect(await transport.send(applicationMessage)).toBe(true)
      expect(maxActive).toBe(1)
    } finally {
      await transport.close()
    }
  })

  it('ignores a stale disconnect callback after an explicit close', async () => {
    const harness = createHarness()
    const states: boolean[] = []
    const transport = new AsiusBluetoothTransport(() => {}, harness.dependencies)
    transport.onstatechange = (state) => states.push(state.connected)
    await transport.reconnect('device-1')

    await transport.close()
    harness.disconnect()

    expect(transport.connected).toBe(false)
    expect(transport.deviceId).toBeUndefined()
    expect(states.at(-1)).toBe(false)
  })
})
