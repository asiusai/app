import { expect, test } from 'bun:test'
import { placeRouteLabels, sampleLabelPath } from './navigation-route-labels.ts'

type Point = [number, number]
const bounds = { left: 20, right: 380, top: 100, bottom: 600 }
const size = { width: 80, height: 40 }
const project = ([x, y]: Point): Point => [200 + x * 100, 550 - y * 100]

test('labels use separate branches instead of the shared trunk', () => {
  const paths = [
    [
      [0, 0],
      [0, 2],
      [-1.5, 3],
      [0, 4],
      [0, 5],
    ],
    [
      [0, 0],
      [0, 2],
      [1.5, 3],
      [0, 4],
      [0, 5],
    ],
  ].map((path) => sampleLabelPath(path as Point[]))
  const labels = placeRouteLabels(paths, project, bounds, [size, size])
  expect(labels[0][0]).toBeLessThan(-0.8)
  expect(labels[1][0]).toBeGreaterThan(0.8)
  for (const label of labels) {
    const [x, y] = project(label)
    expect(x - size.width / 2).toBeGreaterThanOrEqual(bounds.left)
    expect(x + size.width / 2).toBeLessThanOrEqual(bounds.right)
    expect(y - size.height - 8).toBeGreaterThanOrEqual(bounds.top)
    expect(y - 8).toBeLessThanOrEqual(bounds.bottom)
  }
})

test('overlapping routes keep separate time labels', () => {
  const path = sampleLabelPath([
    [0, 0],
    [0, 5],
  ])
  const labels = placeRouteLabels([path, path, path], project, bounds, [size, size, size]).map(project)
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) expect(Math.abs(labels[i][1] - labels[j][1])).toBeGreaterThanOrEqual(size.height + 12)
  }
})

test('long straight segments and dense geometry have the same label positions', () => {
  const sparse: Point[] = [
    [0, 0],
    [0, 1],
    [0, 5],
  ]
  const dense: Point[] = Array.from({ length: 10001 }, (_, i) => [0, i / 2000])
  expect(sampleLabelPath(dense)).toEqual(sampleLabelPath(sparse))
  expect(placeRouteLabels([sampleLabelPath(sparse)], project, bounds, [size])).toEqual([[0, 2.5]])
})

test('duplicate coordinates do not produce invalid positions', () => {
  const path = sampleLabelPath([
    [0, 2],
    [0, 2],
  ])
  expect(placeRouteLabels([path], project, bounds, [size])).toEqual([[0, 2]])
})
