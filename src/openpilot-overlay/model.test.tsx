import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommaModelOverlay } from './index.tsx'
import { drawModelOverlay, type ModelOverlayProps } from './model.ts'

const line = (offset: number) => ({ x: [2, 5, 10, 20, 40, 80], y: Array(6).fill(offset), z: Array(6).fill(0) })
const props: ModelOverlayProps = {
  camera: 'road',
  width: 1344,
  height: 760,
  calibration: { rpyCalib: [0, 0, 0], wideFromDeviceEuler: [0, 0.04, 0], sensor: 'os04c10', deviceType: 'v0', height: 1.22 },
  model: { position: line(0), laneLines: [-5.4, -1.8, 1.8, 5.4].map(line), laneLineProbs: [0.5, 0.9, 0.9, 0.5], roadEdges: [-7, 7].map(line), roadEdgeStds: [0.2, 0.4] },
}

test('live/playback SVG and exported canvas use the same polygons, colors and gradient', () => {
  for (const camera of ['road', 'wideRoad'] as const)
    for (const overriding of [false, true]) {
      const settings = { ...props, camera, overriding }
      const svg = renderToStaticMarkup(<CommaModelOverlay {...settings} />)
      const polygons: { points: number[][]; fill: unknown }[] = []
      const stops: [number, string][] = []
      const gradient = { addColorStop: (offset: number, color: string) => stops.push([offset, color]) }
      let points: number[][] = []
      const context = {
        fillStyle: undefined as unknown,
        beginPath: () => {
          points = []
        },
        moveTo: (...point: number[]) => points.push(point),
        lineTo: (...point: number[]) => points.push(point),
        closePath: () => {},
        fill: () => polygons.push({ points, fill: context.fillStyle }),
        createLinearGradient: () => gradient,
      }
      drawModelOverlay(context as unknown as CanvasRenderingContext2D, settings)
      const svgPolygons = [...svg.matchAll(/<polygon points="([^"]*)" fill="([^"]*)"/g)]
      expect(polygons).toHaveLength(7)
      expect(svgPolygons).toHaveLength(polygons.length)
      polygons.forEach((polygon, index) => {
        expect(polygon.points.map((point) => point.map((value) => value.toFixed(2)).join(',')).join(' ')).toBe(svgPolygons[index][1])
        if (index < 6) expect(polygon.fill).toBe(svgPolygons[index][2])
        else expect(polygon.fill).toBe(gradient)
      })
      expect(polygons[1].fill).toBe(overriding ? 'rgb(255 255 255 / 0.7)' : 'rgb(0 255 64 / 0.7)')
      const svgStops = [...svg.matchAll(/<stop offset="([^"]*)" stop-color="([^"]*)" stop-opacity="([^"]*)"/g)]
      expect(stops).toEqual(svgStops.map((stop) => [Number(stop[1]), stop[2].replace(')', ` / ${stop[3]})`)]))
    }
})

test('multiple video overlays keep separate gradient references', () => {
  const svg = renderToStaticMarkup(
    <>
      <CommaModelOverlay {...props} />
      <CommaModelOverlay {...props} />
    </>,
  )
  const ids = [...svg.matchAll(/<linearGradient id="([^"]*)"/g)].map((match) => match[1])
  expect(new Set(ids).size).toBe(2)
  for (const id of ids) expect(svg).toContain(`fill="url(#${id})"`)
})
