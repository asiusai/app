export type CanFrame = { address: number; src: number; dat: string }
export type CanPacket = { type: 'can'; sequence: number; logMonoTime: string; valid: boolean; encoding: 'base64'; data: CanFrame[] }
export function parseCanPacket(value: unknown): CanPacket {
  const packet = value as CanPacket
  if (
    !packet ||
    packet.type !== 'can' ||
    packet.encoding !== 'base64' ||
    typeof packet.logMonoTime !== 'string' ||
    typeof packet.valid !== 'boolean' ||
    !/^\d+$/.test(packet.logMonoTime) ||
    !Number.isSafeInteger(packet.sequence) ||
    packet.sequence < 1 ||
    packet.logMonoTime.length > 20 ||
    BigInt(packet.logMonoTime) > 0xffffffffffffffffn ||
    !Array.isArray(packet.data) ||
    packet.data.length > 4096
  )
    throw new Error('Invalid CAN stream packet')
  return packet
}
