import { describe, expect, it } from 'bun:test'
import { bluetoothError, pairingModeOffError } from './bluetooth-errors.ts'
import { DeviceRpcError, NOT_AUTHORIZED, PAIRING_MODE_OFF, PAIRING_NOT_CONFIRMED } from './device-errors.ts'

describe('Bluetooth recovery messages', () => {
  it('uses the device error code for inactive pairing and revoked authorization', () => {
    expect(bluetoothError(new DeviceRpcError('x', PAIRING_MODE_OFF)).message).toContain('Device pairing mode is off')
    expect(bluetoothError(new DeviceRpcError('x', NOT_AUTHORIZED)).message).toContain('This app no longer has access')
    const rebond = bluetoothError(new DeviceRpcError('Forget this device in your phone and pair again.', PAIRING_NOT_CONFIRMED))
    expect([rebond.message, rebond.stage]).toEqual(['Forget this device in your phone and pair again.', 'code'])
    // Device messages are for people: text alone selects nothing.
    expect(bluetoothError(new Error('pairing mode is not active')).stage).toBeUndefined()
  })

  it('does not diagnose a generic radio failure as a rejected system prompt', () => {
    expect(bluetoothError(new Error('Bluetooth Device is no longer in range.')).message).toContain('powered on and nearby')
    expect(bluetoothError(new Error('GATT Error Unknown.')).message).toContain('connection did not finish')
    expect(bluetoothError(new Error('GATT Error Unknown.')).message).not.toContain('was rejected')
  })

  it('distinguishes chooser cancellation and keeps raw details for diagnosis', () => {
    const error = bluetoothError(new Error('User cancelled the requestDevice() chooser.'))
    expect(error.message).toContain('No Bluetooth device was selected')
    expect(error.detail).toBe('User cancelled the requestDevice() chooser.')
    expect(bluetoothError(error)).toBe(error)
  })
})

describe('Bluetooth pairing stages', () => {
  it('ties each failure to the pairing step that failed', () => {
    expect(bluetoothError(new DeviceRpcError('x', PAIRING_MODE_OFF)).stage).toBe('mode')
    expect(bluetoothError(new Error('User cancelled the requestDevice() chooser.')).stage).toBe('select')
    expect(bluetoothError(new Error('Bluetooth selection cancelled')).message).toContain('No Bluetooth device was selected')
    expect(bluetoothError(new Error("This phone already has an old Bluetooth pairing for this device. Forget this device in your phone's Bluetooth settings and try again.")).stage).toBe('code')
    expect(bluetoothError(new Error('Bluetooth pairing did not finish. Tap Pair when the phone shows the code.')).stage).toBe('code')
    expect(bluetoothError(new Error('GATT Error Unknown.')).stage).toBe('confirm')
    expect(bluetoothError(new Error('Something else')).stage).toBeUndefined()
  })

  it('names no comma device settings', () => {
    expect(pairingModeOffError().message).not.toMatch(/comma|Panda/i)
  })
})
