import { z } from 'zod'

const number = z.number().finite()
const numbers = z.array(number).max(100)
const path = z.object({ x: numbers, y: numbers, z: numbers })
export const InCarState = z.object({
  alert: z.object({ alertText1: z.string(), alertText2: z.string(), alertSize: z.string(), alertStatus: z.string(), alertType: z.string(), alertHudVisual: z.string() }).partial().nullable(),
  services: z.object({
    deviceState: z
      .object({
        deviceType: z.string(),
        started: z.boolean(),
        chestnutPresent: z.boolean(),
        usbState: z.object({ connected: z.boolean() }),
        networkType: z.string(),
        thermalStatus: z.string(),
        gpuTempC: numbers,
        cpuTempC: numbers,
        freeSpacePercent: number,
      })
      .partial()
      .optional(),
    carState: z.object({ vEgo: number, vEgoCluster: number, vCruiseCluster: number, steeringAngleDeg: number, leftBlinker: z.boolean(), rightBlinker: z.boolean() }).partial().optional(),
    selfdriveState: z
      .object({ enabled: z.boolean(), state: z.string(), alertText1: z.string(), alertText2: z.string(), alertSize: z.string(), alertStatus: z.string(), alertType: z.string(), alertHudVisual: z.string() })
      .partial()
      .optional(),
    driverMonitoringState: z
      .object({
        activePolicy: z.string(),
        isRHD: z.boolean(),
        alertLevel: z.string(),
        lockout: z.boolean(),
        lockoutMinutesRemaining: number.int().nonnegative(),
        visionPolicyState: z.object({ faceDetected: z.boolean(), awarenessPercent: number, isDistracted: z.boolean(), pose: z.object({ pitch: number, yaw: number }).partial() }).partial(),
      })
      .partial()
      .optional(),
    extrinsicsCalibration: z.object({ rpyCalib: numbers, wideFromDeviceEuler: numbers, calStatus: z.string(), height: numbers.optional() }).optional(),
    modelV2: z.object({ position: path, laneLines: z.array(path).max(4), laneLineProbs: numbers, roadEdges: z.array(path).max(2), roadEdgeStds: numbers }).optional(),
    narrowRoadCameraState: z.object({ sensor: z.string() }).optional(),
    wideRoadCameraState: z.object({ sensor: z.string() }).optional(),
  }),
  gpu: z.enum(['unknown', 'disconnected', 'uncompiled', 'ready', 'loading', 'active', 'failed']),
  confidence: number.nullable(),
  torque: number.nullable(),
  camera: z.enum(['road', 'wideRoad']),
  isMetric: z.boolean(),
  alwaysOnDM: z.boolean(),
  offroadAlerts: z.array(z.object({ key: z.string(), text: z.string(), severity: number })).max(100),
})
export type InCarState = z.infer<typeof InCarState>
const Response = z.object({ type: z.literal('inCarState'), id: number.int().positive(), state: InCarState })
export type InCarFrame = z.infer<typeof Response> & { requestedAt: number }

export function parseInCarFrame(value: unknown, id: number, requestedAt: number): InCarFrame {
  const frame = Response.parse(value)
  if (frame.id !== id) throw new Error('Unexpected display update')
  return { ...frame, requestedAt }
}

// Device snapshots can omit a service for a single missed publisher update.
// Bridge only brief gaps, retaining each service's original timestamp. An
// explicit policy/engagement change always replaces the cached value at once.
export class InCarStateBuffer {
  private services = new Map<keyof InCarState['services'], { value: unknown; at: number }>()
  update(frame: InCarFrame): InCarFrame {
    const services = { ...frame.state.services }
    for (const key of Object.keys(services) as (keyof typeof services)[]) {
      if (services[key] !== undefined) this.services.set(key, { value: services[key], at: frame.requestedAt })
    }
    for (const [key, cached] of this.services) {
      if (frame.requestedAt - cached.at > 350) this.services.delete(key)
      else if (services[key] === undefined) Object.assign(services, { [key]: cached.value })
    }
    return { ...frame, state: { ...frame.state, services } }
  }
}
