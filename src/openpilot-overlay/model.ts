import { type OverlayCalibration, type OverlayCamera, type Point3, pathDistance, pathIndex, projectPolygon, projection } from './projection.ts'

export type OpenpilotModel = {
  position: Point3
  laneLines: Point3[]
  laneLineProbs: number[]
  roadEdges: Point3[]
  roadEdgeStds: number[]
}

export type ModelOverlayProps = {
  calibration: OverlayCalibration
  camera: OverlayCamera
  height: number
  model: OpenpilotModel
  width: number
  overriding?: boolean
  showPath?: boolean
}

export const pathGradient = [
  { offset: 0, color: 'rgb(13 248 122)', opacity: 0.4 },
  { offset: 0.5, color: 'rgb(114 255 92)', opacity: 0.35 },
  { offset: 1, color: 'rgb(114 255 92)', opacity: 0 },
] as const

// Live, recorded playback and exported clips share geometry and styling.
export function modelOverlay({ calibration, camera, height, model, width, overriding = false, showPath = true }: ModelOverlayProps) {
  const projected = projection(calibration, camera)
  const maxDistance = pathDistance(model.position)
  const laneMaxIndex = pathIndex(model.laneLines[0] ?? model.position, maxDistance)
  const lines = [
    ...model.laneLines.map((line, index) => {
      const probability = model.laneLineProbs[index] ?? 0
      const adjacent = index === 1 || index === 2
      return {
        polygon: projectPolygon(line, calibration, camera, width, height, (index === 0 ? 0.12 : 0.16) * probability, 0, laneMaxIndex, undefined, true, 0, projected),
        color: `rgb(${adjacent && !overriding ? '0 255 64' : '255 255 255'} / ${Math.min(probability, 0.7)})`,
      }
    }),
    ...model.roadEdges.map((edge, index) => {
      const probability = Math.max(1 - (model.roadEdgeStds[index] ?? 1), 0)
      const adjacent = (model.laneLineProbs[index + 1] ?? 0) < 0.25
      return {
        polygon: projectPolygon(edge, calibration, camera, width, height, 0.16, 0, laneMaxIndex, undefined, true, 0, projected),
        color: `rgb(${adjacent && !overriding ? '0 255 64' : '255 255 255'} / ${Math.min(probability, 0.7)})`,
      }
    }),
  ]
  const path = showPath ? projectPolygon(model.position, calibration, camera, width, height, 0.9, calibration.height ?? 1.22, pathIndex(model.position, maxDistance), undefined, false, 1.5, projected) : []
  return { lines, path }
}

export function drawModelOverlay(context: CanvasRenderingContext2D, props: ModelOverlayProps) {
  const { lines, path } = modelOverlay(props)
  const polygon = (points: [number, number][], fill: string | CanvasGradient) => {
    if (points.length < 3) return
    context.beginPath()
    context.moveTo(...points[0])
    for (const point of points.slice(1)) context.lineTo(...point)
    context.closePath()
    context.fillStyle = fill
    context.fill()
  }
  for (const line of lines) polygon(line.polygon, line.color)
  const top = Math.min(...path.map((point) => point[1]))
  const bottom = Math.max(...path.map((point) => point[1]))
  if (path.length >= 3 && bottom > top) {
    const gradient = context.createLinearGradient(0, bottom, 0, top)
    for (const stop of pathGradient) gradient.addColorStop(stop.offset, stop.color.replace(')', ` / ${stop.opacity})`))
    polygon(path, gradient)
  }
}
