import { expect, test } from 'bun:test'
import { busyReason, deviceErrorMessage, DeviceRpcError, DEVICE_BUSY, METHOD_NOT_AVAILABLE, methodUnavailable, rpcError } from './device-errors.ts'
import { deviceRpc } from './device/rpc.ts'
import type { TransportClient } from './device/transport.ts'

test('agent errors are recognized by code only', () => {
  expect(busyReason(new DeviceRpcError('Device is busy: engaged', DEVICE_BUSY, { reason: 'engaged' }))).toBe('engaged')
  expect(busyReason(new DeviceRpcError('Locked', DEVICE_BUSY))).toBe('busy')
  // Messages are for people: the text alone means nothing.
  expect(busyReason(new Error('Device is busy: OS update'))).toBeUndefined()
  expect(methodUnavailable(new DeviceRpcError('anything', METHOD_NOT_AVAILABLE))).toBe(true)
  expect(methodUnavailable(new Error('Method not available: no program provides it'))).toBe(false)
  expect(deviceErrorMessage(new DeviceRpcError('x', DEVICE_BUSY, { reason: 'engaged' }))).toBe('The device is busy (engaged). Try again when it is free.')
  expect(deviceErrorMessage(new DeviceRpcError('x', METHOD_NOT_AVAILABLE))).toBe('The installed software does not provide this function.')
  expect(deviceErrorMessage(new Error('Other'))).toBe('Other')
  expect(rpcError({ code: -32001, message: 'Device is busy: engaged', data: { reason: 'engaged' } })).toMatchObject({ code: DEVICE_BUSY, data: { reason: 'engaged' } })
})

test('the web RPC client keeps the JSON-RPC error code', async () => {
  const transport = {} as TransportClient
  transport.sendText = async (_to: string, text: string) => {
    const { id } = JSON.parse(text)
    queueMicrotask(() => transport.onmessage?.(JSON.stringify({ jsonrpc: '2.0', id, error: { code: DEVICE_BUSY, message: 'Device is busy: engaged', data: { reason: 'engaged' } } }), 'device'))
    return true
  }
  const api = deviceRpc(transport, 'device')
  const error = await api.call('uninstallSoftware').catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(DeviceRpcError)
  expect((error as DeviceRpcError).code).toBe(DEVICE_BUSY)
  expect(busyReason(error)).toBe('engaged')
  api.close()
})
