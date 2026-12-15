import type { InCarState } from './in-car-stream.ts'
import type { RouteLogFrame } from './route-log.ts'
import type { AthenaCamera } from './webrtc.ts'

// Sample telemetry delivered on the same WebRTC channel as real device state.
export async function createDemoDisplay(id: number, recorded?: RouteLogFrame, camera: AthenaCamera = 'road') {
  const calibration = recorded?.calibration
  const speed = recorded?.speed !== undefined ? recorded.speed / 3.6 : 11.1
  const enabled = recorded?.enabled ?? true
  const state: InCarState = {
    services: {
      deviceState: { deviceType: calibration?.deviceType ?? 'v0', started: true, chestnutPresent: false, networkType: 'wifi', thermalStatus: 'ok' },
      carState: { vEgo: speed, vEgoCluster: speed > 0 ? speed + 0.2 : 0, vCruiseCluster: recorded?.cruise ?? 55, steeringAngleDeg: recorded?.steeringAngle ?? 0 },
      selfdriveState: { enabled, state: enabled ? 'enabled' : 'disabled' },
      driverMonitoringState: recorded?.monitoring ?? { activePolicy: 'vision', isRHD: false, visionPolicyState: { faceDetected: true, awarenessPercent: 100, isDistracted: false } },
      extrinsicsCalibration: calibration?.rpyCalib.length === 3 ? { ...calibration, calStatus: 'calibrated', height: calibration.height === undefined ? undefined : [calibration.height] } : undefined,
      modelV2: recorded?.model,
      narrowRoadCameraState: recorded?.roadSensor ? { sensor: recorded.roadSensor } : undefined,
      wideRoadCameraState: recorded?.wideSensor ? { sensor: recorded.wideSensor } : undefined,
    },
    alert: null,
    gpu: 'active',
    confidence: recorded?.confidence ?? 0.9,
    torque: recorded?.torque ?? 0,
    camera: camera === 'wideRoad' ? 'wideRoad' : 'road',
    isMetric: true,
    alwaysOnDM: false,
    offroadAlerts: [],
  }
  return { type: 'inCarState' as const, id, state }
}
