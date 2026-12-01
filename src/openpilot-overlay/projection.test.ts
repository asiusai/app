import { expect, test } from 'bun:test'
import { projectPath } from './projection.ts'

test('Asius road overlay uses its measured 4.35 mm lens calibration', () => {
  const point = { x: [10], y: [1], z: [1.22] }
  const calibration = { rpyCalib: [0, 0, 0], wideFromDeviceEuler: [0, 0, 0], sensor: 'os04c10', deviceType: 'v0' }
  const [[x, y]] = projectPath(point, calibration, 'road', 1344, 760)
  expect(x).toBeCloseTo(780.3, 5)
  expect(y).toBeCloseTo(512.126, 5)
  const [[scaledX, scaledY]] = projectPath(point, calibration, 'road', 672, 380)
  expect(scaledX).toBeCloseTo(x / 2, 5)
  expect(scaledY).toBeCloseTo(y / 2, 5)
})

test('Asius wide overlay uses the equidistant fisheye lens model', () => {
  const point = { x: [10], y: [1], z: [1.22] }
  const calibration = { rpyCalib: [0, 0, 0], wideFromDeviceEuler: [0, 0, 0], sensor: 'os04c10', deviceType: 'v0' }
  const [[x, y]] = projectPath(point, calibration, 'wideRoad', 1344, 760)
  const theta = Math.atan2(Math.hypot(1, 1.22), 10) / Math.hypot(1, 1.22)
  expect(x).toBeCloseTo(672 + 425.25 * theta, 5)
  expect(y).toBeCloseTo(380 + 425.25 * 1.22 * theta, 5)
  const [[pinholeX]] = projectPath(point, { ...calibration, deviceType: 'tici' }, 'wideRoad', 1344, 760)
  expect(pinholeX).toBeCloseTo(714.525, 5)
})
