export type Point3 = { x: number[]; y: number[]; z: number[] }
export type OverlayCamera = 'road' | 'wideRoad'
export type OverlayCalibration = { rpyCalib: number[]; wideFromDeviceEuler: number[]; sensor: string; deviceType?: string; height?: number }

type Matrix3 = [[number, number, number], [number, number, number], [number, number, number]]

const VIEW_FROM_DEVICE: Matrix3 = [
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 0],
]

const multiply = (a: Matrix3, b: Matrix3): Matrix3 => [
  [
    a[0][0] * b[0][0] + a[0][1] * b[1][0] + a[0][2] * b[2][0],
    a[0][0] * b[0][1] + a[0][1] * b[1][1] + a[0][2] * b[2][1],
    a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2] * b[2][2],
  ],
  [
    a[1][0] * b[0][0] + a[1][1] * b[1][0] + a[1][2] * b[2][0],
    a[1][0] * b[0][1] + a[1][1] * b[1][1] + a[1][2] * b[2][1],
    a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2] * b[2][2],
  ],
  [
    a[2][0] * b[0][0] + a[2][1] * b[1][0] + a[2][2] * b[2][0],
    a[2][0] * b[0][1] + a[2][1] * b[1][1] + a[2][2] * b[2][1],
    a[2][0] * b[0][2] + a[2][1] * b[1][2] + a[2][2] * b[2][2],
  ],
]

const multiplyPoint = (matrix: Matrix3, point: [number, number, number]): [number, number, number] => [
  matrix[0][0] * point[0] + matrix[0][1] * point[1] + matrix[0][2] * point[2],
  matrix[1][0] * point[0] + matrix[1][1] * point[1] + matrix[1][2] * point[2],
  matrix[2][0] * point[0] + matrix[2][1] * point[1] + matrix[2][2] * point[2],
]

const rotation = ([roll = 0, pitch = 0, yaw = 0]: number[]): Matrix3 => {
  const cr = Math.cos(roll)
  const sr = Math.sin(roll)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  return [
    [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
    [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
    [-sp, cp * sr, cp * cr],
  ]
}

const cameraConfig = (sensor: string, camera: OverlayCamera, deviceType?: string) => {
  const os04c10 = sensor === 'os04c10'
  // The Asius v0 wide camera has a 1.7 mm equidistant fisheye lens (r = f * theta); other cameras use a pinhole model.
  if (camera === 'wideRoad') return { width: os04c10 ? 1344 : 1928, height: os04c10 ? 760 : 1208, focal: os04c10 ? 425.25 : 567, equidistant: os04c10 && deviceType === 'v0' }
  return { width: os04c10 ? 1344 : 1928, height: os04c10 ? 760 : 1208, focal: os04c10 ? (deviceType === 'v0' ? 1083 : 1141.5) : 2648, equidistant: false }
}

const projectPoint = (point: [number, number, number], viewFromCalib: Matrix3, config: ReturnType<typeof cameraConfig>, width: number, height: number): [number, number] | null => {
  const view = multiplyPoint(viewFromCalib, point)
  if (view[2] <= 0.001) return null
  const radial = Math.hypot(view[0], view[1])
  const scale = config.equidistant && radial > 1e-9 ? Math.atan2(radial, view[2]) / radial : 1 / view[2]
  return [(config.focal * view[0] * scale + config.width / 2) * (width / config.width), (config.focal * view[1] * scale + config.height / 2) * (height / config.height)]
}

export const projection = (calibration: OverlayCalibration, camera: OverlayCamera) => {
  const deviceFromCalib = rotation(calibration.rpyCalib)
  const viewFromCalib = camera === 'wideRoad' ? multiply(multiply(VIEW_FROM_DEVICE, rotation(calibration.wideFromDeviceEuler)), deviceFromCalib) : multiply(VIEW_FROM_DEVICE, deviceFromCalib)
  return { config: cameraConfig(calibration.sensor, camera, calibration.deviceType), viewFromCalib }
}
export type Projection = ReturnType<typeof projection>

export const projectPath = (path: Point3, calibration: OverlayCalibration, camera: OverlayCamera, width: number, height: number, zOffset = 0) => {
  const { config, viewFromCalib } = projection(calibration, camera)
  const points: [number, number][] = []

  for (let index = 0; index < path.x.length; index++) {
    const point = projectPoint([path.x[index] ?? 0, path.y[index] ?? 0, (path.z[index] ?? 0) + zOffset], viewFromCalib, config, width, height)
    if (!point) continue
    const [x, y] = point
    if (x > 1 && x < width - 1 && y > 1 && y < height - 1) points.push([x, y])
  }
  return points
}

const interpolateAtDistance = (path: Point3, index: number, distance: number): [number, number, number] | null => {
  if (index <= 0 || index >= path.x.length - 1) return null
  const x0 = path.x[index] ?? 0
  const x1 = path.x[index + 1] ?? x0
  if (x1 === x0) return null
  const t = (distance - x0) / (x1 - x0)
  return [distance, (path.y[index] ?? 0) + t * ((path.y[index + 1] ?? 0) - (path.y[index] ?? 0)), (path.z[index] ?? 0) + t * ((path.z[index + 1] ?? 0) - (path.z[index] ?? 0))]
}

export const pathDistance = (path: Point3) => Math.min(100, Math.max(10, path.x.at(-1) ?? 10))

export const pathIndex = (path: Point3, distance: number) => {
  let result = 0
  path.x.forEach((x, index) => {
    if (x <= distance) result = index
  })
  return result
}

export const projectPolygon = (
  path: Point3,
  calibration: OverlayCalibration,
  camera: OverlayCamera,
  width: number,
  height: number,
  yOffset: number,
  zOffset: number,
  maxIndex: number,
  maxDistance?: number,
  allowInvert = true,
  minDistance = 0,
  projected?: Projection,
) => {
  const { config, viewFromCalib } = projected ?? projection(calibration, camera)
  const source: [number, number, number][] = []
  const minIndex = pathIndex(path, minDistance)
  const interpolatedStart = minDistance > 0 ? interpolateAtDistance(path, minIndex, minDistance) : null
  if (interpolatedStart) source.push(interpolatedStart)
  for (let index = interpolatedStart ? minIndex + 1 : 0; index <= Math.min(maxIndex, path.x.length - 1); index++) {
    const x = path.x[index] ?? 0
    if (x >= minDistance) source.push([x, path.y[index] ?? 0, path.z[index] ?? 0])
  }
  if (maxDistance !== undefined) {
    const interpolated = interpolateAtDistance(path, maxIndex, maxDistance)
    if (interpolated) source.push(interpolated)
  }

  const left: [number, number][] = []
  const right: [number, number][] = []
  for (const [x, y, z] of source) {
    const leftPoint = projectPoint([x, y - yOffset, z + zOffset], viewFromCalib, config, width, height)
    const rightPoint = projectPoint([x, y + yOffset, z + zOffset], viewFromCalib, config, width, height)
    if (!leftPoint || !rightPoint) continue
    const inClip =
      leftPoint[0] >= -500 &&
      leftPoint[0] <= width + 500 &&
      leftPoint[1] >= -500 &&
      leftPoint[1] <= height + 500 &&
      rightPoint[0] >= -500 &&
      rightPoint[0] <= width + 500 &&
      rightPoint[1] >= -500 &&
      rightPoint[1] <= height + 500
    if (inClip) {
      left.push(leftPoint)
      right.push(rightPoint)
    }
  }

  if (!allowInvert && left.length > 1) {
    let minimum = Number.POSITIVE_INFINITY
    const keep = left.map(([, y]) => {
      minimum = Math.min(minimum, y)
      return y === minimum
    })
    return [...left.filter((_, index) => keep[index]), ...right.filter((_, index) => keep[index]).reverse()]
  }
  return [...left, ...right.reverse()]
}
