// Match mici/onroad/driver_state.py, including the cone texture's -90 degree
// origin and the driver-monitoring pose convention for left/right-hand drive.
export function headRotation(pitch: number, yaw: number, isRHD: boolean) {
  return (Math.atan2((pitch + Math.PI / 30) * 2, yaw * (isRHD ? 1 : -1)) * 180) / Math.PI - 90
}

export function unwrapRotation(previous: number, next: number) {
  return previous + ((((next - previous + 180) % 360) + 360) % 360) - 180
}
