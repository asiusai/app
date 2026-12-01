const pairingInstructions = 'Hold the Asius Panda button for three seconds, or select Bluetooth Pairing in the comma device settings. Then select the device.'
const approvalInstructions = 'Compare the spoken code with your phone. Confirm matching digits on both devices within 30 seconds.'

export class BluetoothConnectionError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message)
    this.name = 'BluetoothConnectionError'
  }
}

export const bluetoothError = (error: unknown, phase?: string, pairingMode?: boolean): BluetoothConnectionError => {
  if (error instanceof BluetoothConnectionError) return error
  const raw = error instanceof Error ? error.message : String(error)
  const detail = phase ? `${phase}: ${raw}` : raw
  if (phase === 'checking device pairing mode' && /characteristic.*(?:not found|no.*matching)|no characteristics/i.test(raw))
    return new BluetoothConnectionError('This device needs a software update before Bluetooth pairing. Update the device, then try again.', detail)
  if (/pairing mode is not active|pairing mode is off/i.test(raw)) return new BluetoothConnectionError(`Device pairing mode is off. ${pairingInstructions}`, detail)
  if (/app is not authorized/i.test(raw)) return new BluetoothConnectionError(`This app no longer has access to the device. ${pairingInstructions}`, detail)
  if (/user cancelled|user canceled|user denied.*permission|no device selected/i.test(raw)) return new BluetoothConnectionError('No Bluetooth device was selected. Choose Select device and select your device.', detail)
  if (/not paired|authentication|authorization|not authorized|access denied|pairing.*(?:reject|denied|cancel)|insufficient.*(?:encrypt|security)|confirm value failed/i.test(raw)) {
    return new BluetoothConnectionError(
      pairingMode === false ? `Device pairing mode is off. ${pairingInstructions} Then approve the system Bluetooth prompt with Pair or Confirm.` : `System Bluetooth pairing was not completed. ${approvalInstructions} Then try again.`,
      detail,
    )
  }
  if (/no longer in range|device.*(?:unreachable|not found)|connection timeout/i.test(raw)) return new BluetoothConnectionError('Could not reach the Bluetooth device. Check that it is powered on and nearby, then try again.', detail)
  if (/GATT operation already in progress|Bluetooth is busy/i.test(raw))
    return new BluetoothConnectionError('Bluetooth is busy. Wait for the current connection attempt to finish. If another app or browser tab is connecting to this device, close it and try again.', detail)
  if (/handshake|GATT|timed out|timeout|disconnected/i.test(raw)) {
    return new BluetoothConnectionError(
      `The Bluetooth connection did not finish. ${pairingMode !== true ? 'For a new pairing, hold the device button for 3 seconds. ' : ''}${approvalInstructions} Keep the device nearby and try again.`,
      detail,
    )
  }
  return new BluetoothConnectionError(raw, phase ? detail : undefined)
}
