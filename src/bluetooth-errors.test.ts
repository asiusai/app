import { describe, expect, it } from 'bun:test'
import { bluetoothError } from './bluetooth-errors.ts'

describe('Bluetooth recovery messages', () => {
  it('uses the device response for inactive pairing and revoked authorization', () => {
    expect(bluetoothError(new Error('pairing mode is not active')).message).toContain('Device pairing mode is off')
    expect(bluetoothError(new Error('app is not authorized')).message).toContain('This app no longer has access')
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
