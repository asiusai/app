import type { InCarState } from './in-car-stream.ts'
import type { RouteLogFrame } from './route-log.ts'
import type { AthenaCamera } from './webrtc.ts'

// Sample telemetry delivered on the same WebRTC channel as real device state.
export async function createDemoDisplay(id: number, recorded?: RouteLogFrame, camera: AthenaCamera = 'road') {
  const calibration = recorded?.calibration
  const state: InCarState = {
    services: {
      deviceState: { deviceType: calibration?.deviceType ?? 'tici', started: true, chestnutPresent: true, networkType: 'wifi', thermalStatus: 'ok' },
      carState: { vEgo: 24.2, vEgoCluster: 24.5, vCruiseCluster: 100, steeringAngleDeg: 0 },
      selfdriveState: { enabled: true, state: 'enabled' },
      driverMonitoringState: { activePolicy: 'vision', isRHD: false, visionPolicyState: { faceDetected: true, awarenessPercent: 100, isDistracted: false } },
      extrinsicsCalibration: calibration?.rpyCalib.length === 3 ? { ...calibration, calStatus: 'calibrated', height: calibration.height === undefined ? undefined : [calibration.height] } : undefined,
      modelV2: recorded?.model,
      narrowRoadCameraState: recorded?.roadSensor ? { sensor: recorded.roadSensor } : undefined,
      wideRoadCameraState: recorded?.wideSensor ? { sensor: recorded.wideSensor } : undefined,
    },
    alert: null,
    gpu: 'active',
    confidence: 0.9,
    torque: 0,
    camera: camera === 'wideRoad' ? 'wideRoad' : 'road',
    isMetric: true,
    alwaysOnDM: false,
    offroadAlerts: [],
  }
  return { type: 'inCarState' as const, id, state }
}
