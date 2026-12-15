import { expect, test } from 'bun:test'
import { busyReason, deviceErrorMessage, DeviceRpcError, DEVICE_BUSY, METHOD_NOT_AVAILABLE, methodUnavailable } from './device-errors.ts'
import { openpilot } from './device/openpilot.ts'
import type { TransportClient } from './device/transport.ts'

test('agent errors are recognized by code and, for native sessions, by message', () => {
  expect(busyReason(new DeviceRpcError('Device is busy: engaged', DEVICE_BUSY))).toBe('engaged')
  expect(busyReason(new Error('Device is busy: OS update'))).toBe('OS update')
  expect(busyReason(new DeviceRpcError('Locked', DEVICE_BUSY))).toBe('busy')
  expect(busyReason(new Error('busy network'))).toBeUndefined()
  expect(methodUnavailable(new DeviceRpcError('anything', METHOD_NOT_AVAILABLE))).toBe(true)
  expect(methodUnavailable(new Error('Method not available: no program provides it'))).toBe(true)
  expect(methodUnavailable(new Error('Unknown parameter'))).toBe(false)
  expect(deviceErrorMessage(new Error('Device is busy: engaged'))).toBe('The device is busy (engaged). Try again when it is free.')
  expect(deviceErrorMessage(new Error('Method not available: no program provides it'))).toBe('The installed software does not provide this function.')
  expect(deviceErrorMessage(new Error('Other'))).toBe('Other')
})

test('the web RPC client keeps the JSON-RPC error code', async () => {
  const transport = {} as TransportClient
  transport.sendText = async (_to: string, text: string) => {
    const { id } = JSON.parse(text)
    queueMicrotask(() => transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id, error: { code: DEVICE_BUSY, message: 'Device is busy: engaged' } }), 'device'))
    return true
  }
  const api = openpilot(transport, 'device')
  const error = await api.call('uninstallSoftware').catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(DeviceRpcError)
  expect((error as DeviceRpcError).code).toBe(DEVICE_BUSY)
  api.close()
})
