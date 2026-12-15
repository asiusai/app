// The app supports only the Asius v0 with VamOS. Bluetooth status and pairing report `asius-v0`; recordings report `v0`.
const DEVICE_TYPES: Record<string, string> = {
  'asius-v0': 'Asius v0',
  v0: 'Asius v0',
}

export const deviceModelName = (deviceType?: string) => (deviceType ? (DEVICE_TYPES[deviceType.toLowerCase()] ?? deviceType) : undefined)
