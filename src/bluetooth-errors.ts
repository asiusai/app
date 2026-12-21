import { errorCode, NOT_AUTHORIZED, PAIRING_MODE_OFF, PAIRING_NOT_CONFIRMED } from './device-errors.ts'

const pairingInstructions = 'Hold the device button for 3 seconds until the lights blink blue. Then select the device.'
const approvalInstructions = 'Tap Pair on the phone. Then press the device button within 1 minute.'

/** The pairing step that failed: pairing mode, device selection, system code prompt, or device confirmation. */
export type PairingStage = 'mode' | 'select' | 'code' | 'confirm'

export class BluetoothConnectionError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
    readonly stage?: PairingStage,
  ) {
    super(message)
    this.name = 'BluetoothConnectionError'
  }
}

/** The device status reports pairing mode off for a new app. */
export const pairingModeOffError = (detail = 'pairing mode is off') => new BluetoothConnectionError(`Device pairing mode is off. ${pairingInstructions}`, detail, 'mode')

/**
 * A message and pairing stage for a Bluetooth failure. Device errors match on their JSON-RPC code (VamOS docs/vamosd.md).
 * The other patterns match platform errors from Android and iOS, which have no stable codes.
 */
export const bluetoothError = (error: unknown, phase?: string, pairingMode?: boolean): BluetoothConnectionError => {
  if (error instanceof BluetoothConnectionError) return error
  const raw = error instanceof Error ? error.message : String(error)
  const detail = phase ? `${phase}: ${raw}` : raw
  switch (errorCode(error)) {
    case PAIRING_MODE_OFF:
      return pairingModeOffError(detail)
    case NOT_AUTHORIZED:
      return new BluetoothConnectionError(`This app no longer has access to the device. ${pairingInstructions}`, detail, 'mode')
    case PAIRING_NOT_CONFIRMED:
      return new BluetoothConnectionError(raw, detail, 'code')
  }
  if (phase === 'checking device pairing mode' && /characteristic.*(?:not found|no.*matching)|no characteristics/i.test(raw))
    return new BluetoothConnectionError('This device needs a software update before Bluetooth pairing. Update the device, then try again.', detail, 'mode')
  if (/old bluetooth pairing/i.test(raw)) return new BluetoothConnectionError(raw, detail, 'code')
  if (/pairing did not finish/i.test(raw)) return new BluetoothConnectionError(`System Bluetooth pairing was not completed. ${approvalInstructions} Then try again.`, detail, 'code')
  if (/user cancelled|user canceled|selection cancell?ed|user denied.*permission|no device selected/i.test(raw)) return new BluetoothConnectionError('No Bluetooth device was selected. Tap Select device and choose your device.', detail, 'select')
  if (/not paired|authentication|authorization|not authorized|access denied|pairing.*(?:reject|denied|cancel)|insufficient.*(?:encrypt|security)|confirm value failed/i.test(raw)) {
    return new BluetoothConnectionError(
      pairingMode === false ? `Device pairing mode is off. ${pairingInstructions} Then tap Pair in the system Bluetooth prompt.` : `System Bluetooth pairing was not completed. ${approvalInstructions} Then try again.`,
      detail,
      pairingMode === false ? 'mode' : 'code',
    )
  }
  if (/no longer in range|device.*(?:unreachable|not found)|connection timeout/i.test(raw))
    return new BluetoothConnectionError('Could not reach the Bluetooth device. Check that it is powered on and nearby, then try again.', detail, 'select')
  if (/GATT operation already in progress|Bluetooth is busy/i.test(raw))
    return new BluetoothConnectionError('Bluetooth is busy. Wait for the current connection attempt to finish. If another app or browser tab is connecting to this device, close it and try again.', detail)
  if (/handshake|GATT|timed out|timeout|disconnected/i.test(raw)) {
    return new BluetoothConnectionError(
      `The Bluetooth connection did not finish. ${pairingMode !== true ? 'For a new pairing, hold the device button for 3 seconds. ' : ''}${approvalInstructions} Keep the device nearby and try again.`,
      detail,
      'confirm',
    )
  }
  return new BluetoothConnectionError(raw, phase ? detail : undefined)
}
