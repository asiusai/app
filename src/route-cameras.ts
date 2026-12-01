import type { RouteFile } from './storage/schema.ts'

export function cameraFiles(files: RouteFile[], name: string) {
  const selected = new Map<number, RouteFile>()
  if (name === 'fcamera.mp4' || name === 'ecamera.mp4') {
    for (const file of files) if (file.name === 'qcamera.mp4' && file.uploadedAt) selected.set(file.segment, file)
  }
  for (const file of files) if (file.name === name && file.uploadedAt) selected.set(file.segment, file)
  return [...selected.values()].sort((a, b) => a.segment - b.segment)
}

export function cameraKind(name?: string): 'road' | 'wideRoad' | 'driver' {
  return name === 'ecamera.mp4' ? 'wideRoad' : name === 'dcamera.mp4' ? 'driver' : 'road'
}
