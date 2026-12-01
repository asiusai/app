import type { AppClient } from './app-client.ts'
import { OPENPILOT_METHODS } from './openpilot-methods.ts'
import { ZodError } from 'zod'

export class VideoPreparationError extends Error {}

// The device requests TURN using its own registered identity. Do not cache this
// result in the app: each new stream checks the device's current connectivity.
export async function getIceServers(client: AppClient, device: string): Promise<RTCIceServer[]> {
  let raw: unknown
  try {
    raw = await client.callMethod(device, 'prepareLive', { phoneOnline: globalThis.navigator?.onLine !== false }, 12000)
  } catch (error) {
    if (error instanceof ZodError) throw new VideoPreparationError('Invalid video setup response. Update the device and retry.')
    throw error
  }
  const parsed = OPENPILOT_METHODS.prepareLive.result.safeParse(raw)
  if (!parsed.success) throw new VideoPreparationError('Invalid video setup response. Update the device and retry.')
  const result = parsed.data
  if (result.mode === 'unavailable') throw new VideoPreparationError(result.error)
  if (result.expiresAt <= Date.now()) throw new VideoPreparationError('Video credentials expired. Check the device clock and retry.')
  return result.iceServers
}
