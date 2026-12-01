import { expect, test } from 'bun:test'
import type { RouteFile } from './storage/schema.ts'
import { cameraFiles, cameraKind } from './route-cameras.ts'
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
