import { expect, test } from 'bun:test'
import type { RouteFile } from './storage/schema.ts'
import { cameraFiles, cameraKind, cameraOptions } from './route-cameras.ts'
const file = (segment: number, name: string, uploaded = true) => ({ segment, name, uploadedAt: uploaded ? 1 : null }) as RouteFile

test('selected cameras override previews only for uploaded segments', () => {
  const files = [file(0, 'qcamera.mp4'), file(1, 'qcamera.mp4'), file(2, 'qcamera.mp4'), file(1, 'ecamera.mp4'), file(2, 'ecamera.mp4', false)]
  expect(cameraFiles(files, 'ecamera.mp4').map((f) => [f.segment, f.name])).toEqual([
    [0, 'qcamera.mp4'],
    [1, 'ecamera.mp4'],
    [2, 'qcamera.mp4'],
  ])
  expect(cameraFiles(files, 'fcamera.mp4')).toEqual(files.slice(0, 3))
  expect(cameraFiles(files, 'qcamera.mp4')).toEqual(files.slice(0, 3))
  expect(cameraFiles(files, 'dcamera.mp4')).toEqual([])
  expect(cameraFiles(files, 'ecamera.mp4').map((f) => cameraKind(f.name))).toEqual(['road', 'wideRoad', 'road'])
})

test('missing previews do not hide selected camera segments', () => {
  expect(cameraFiles([file(2, 'ecamera.mp4'), file(0, 'qcamera.mp4')], 'ecamera.mp4').map((f) => f.segment)).toEqual([0, 2])
})

test('bottom views use only the own footage of a camera', () => {
  const previewOnly = cameraOptions([file(0, 'qcamera.mp4'), file(1, 'qcamera.mp4')])
  const wide = previewOnly.find((option) => option.name === 'ecamera.mp4')!
  // Main can still play Wide from Preview; a bottom view shows nothing.
  expect(wide.files.map((f) => f.name)).toEqual(['qcamera.mp4', 'qcamera.mp4'])
  expect(wide.corner).toBeUndefined()

  const partial = cameraOptions([file(0, 'qcamera.mp4'), file(1, 'qcamera.mp4'), file(1, 'ecamera.mp4'), file(0, 'fcamera.mp4'), file(1, 'fcamera.mp4')])
  const partialWide = partial.find((option) => option.name === 'ecamera.mp4')!
  expect(partialWide.corner?.files.map((f) => [f.segment, f.name])).toEqual([[1, 'ecamera.mp4']])
  // Nothing substituted: the same object, so a swap keeps the loaded video.
  const road = partial.find((option) => option.name === 'fcamera.mp4')!
  expect(road.corner).toBe(road)
  expect(partial.find((option) => option.name === 'dcamera.mp4')).toBeUndefined()
  expect(cameraOptions([], true).every((option) => option.corner === option)).toBe(true)
})
