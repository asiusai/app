type Point = [number, number]
type Bounds = { left: number; top: number; right: number; bottom: number }

// Bound layout work independently of route length. Sample by distance so long,
// straight segments remain available for labels, even with very few vertices.
export function sampleLabelPath(coordinates: Point[]): Point[] {
  if (!coordinates.length) return []
  const lengths = [0]
  const scale = Math.cos((coordinates[0][1] * Math.PI) / 180)
  for (let i = 1; i < coordinates.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot((coordinates[i][0] - coordinates[i - 1][0]) * scale, coordinates[i][1] - coordinates[i - 1][1]))
  }
  const total = lengths.at(-1)!
  if (!total) return [coordinates[0]]
  let segment = 1
  return Array.from({ length: 65 }, (_, index) => {
    const distance = (index / 64) * total
    while (segment < coordinates.length - 1 && lengths[segment] < distance) segment++
    const fraction = (distance - lengths[segment - 1]) / Math.max(1e-12, lengths[segment] - lengths[segment - 1])
    const a = coordinates[segment - 1],
      b = coordinates[segment]
    return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]
  })
}

function distanceToPath([x, y]: Point, path: Point[]) {
  let distance = Infinity
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i]
    const dx = b[0] - a[0],
      dy = b[1] - a[1]
    const fraction = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / Math.max(1e-12, dx * dx + dy * dy)))
    distance = Math.min(distance, Math.hypot(x - a[0] - dx * fraction, y - a[1] - dy * fraction))
  }
  return distance
}

// Prefer separate branches, keep labels inside the clear map area, and avoid
// other labels. Recalculate after a map gesture, not on each animation frame.
export function placeRouteLabels(paths: Point[][], project: (coordinate: Point) => Point, bounds: Bounds, sizes: { width: number; height: number }[]): Point[] {
  const projected = paths.map((path) => path.map(project))
  const placed: Bounds[] = []
  return paths.map((path, routeIndex) => {
    const { width, height } = sizes[routeIndex]
    let best = Math.floor(path.length / 2),
      bestScore = -Infinity
    for (let i = 1; i < path.length - 1; i++) {
      const point = projected[routeIndex][i]
      const box = { left: point[0] - width / 2, right: point[0] + width / 2, top: point[1] - height - 8, bottom: point[1] - 8 }
      const overflow = Math.max(0, bounds.left - box.left) + Math.max(0, box.right - bounds.right) + Math.max(0, bounds.top - box.top) + Math.max(0, box.bottom - bounds.bottom)
      const overlap = placed.reduce((sum, other) => sum + Math.max(0, Math.min(box.right, other.right) - Math.max(box.left, other.left) + 12) * Math.max(0, Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) + 12), 0)
      const separation = Math.min(120, ...projected.filter((_, index) => index !== routeIndex).map((other) => distanceToPath(point, other)))
      const score = separation - Math.abs(i / (path.length - 1) - 0.5) * 60 - overflow * 100 - overlap * 10
      if (score > bestScore) {
        best = i
        bestScore = score
      }
    }
    const point = projected[routeIndex][best]
    placed.push({ left: point[0] - width / 2, right: point[0] + width / 2, top: point[1] - height - 8, bottom: point[1] - 8 })
    return path[best]
  })
}
