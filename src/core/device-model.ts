const DEVICE_TYPES: Record<string, string> = {
  mici: 'comma four',
  tici: 'comma three',
  tizi: 'comma 3X',
  pc: 'PC',
  v0: 'Asius v0',
  asius: 'Asius v0',
  'asius-v0': 'Asius v0',
  dragon: 'Asius v0',
  'dragon-q6a': 'Asius v0',
  'radxa dragon q6a': 'Asius v0',
  'asius-one': 'Asius v0',
}

export const deviceModelName = (deviceType?: string) => (deviceType ? (DEVICE_TYPES[deviceType.toLowerCase()] ?? deviceType) : undefined)
