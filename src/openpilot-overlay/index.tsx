import { useId } from 'react'
import { type ModelOverlayProps, modelOverlay, pathGradient } from './model.ts'

const points = (polygon: [number, number][]) => polygon.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')

const Polygon = ({ color, polygon }: { color: string; polygon: [number, number][] }) => (polygon.length >= 3 ? <polygon points={points(polygon)} fill={color} /> : null)

export const CommaModelOverlay = (props: ModelOverlayProps) => {
  const { width, height } = props
  const { lines, path } = modelOverlay(props)
  const gradientId = useId()

  return (
    <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
          {pathGradient.map((stop) => (
            <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} stopOpacity={stop.opacity} />
          ))}
        </linearGradient>
      </defs>

      {lines.map((line, index) => (
        <Polygon key={index} polygon={line.polygon} color={line.color} />
      ))}
      <polygon points={points(path)} fill={`url(#${gradientId})`} />
    </svg>
  )
}

export type { OverlayCalibration, OverlayCamera, Point3 } from './projection.ts'
export type { OpenpilotModel } from './model.ts'
export { projectPath } from './projection.ts'
