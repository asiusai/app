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

/** Cameras a recording view can show, in menu order. */
export const cameraNames = [
  ['qcamera.mp4', 'Preview', 'road'],
  ['fcamera.mp4', 'Road', 'road'],
  ['ecamera.mp4', 'Wide', 'wideRoad'],
  ['dcamera.mp4', 'Cabin', 'driver'],
] as const

export type CameraOption = { name: string; label: string; kind: 'road' | 'wideRoad' | 'driver'; files: RouteFile[] }

/**
 * The cameras of a drive. Main plays `files`, which fall back to Preview where Road or Wide is
 * missing. A bottom view plays `corner`: only the camera's own footage, because Preview is the
 * road view and never Wide; undefined without any. `corner` is the same object when nothing is
 * substituted, so moving a camera between Main and a corner keeps its loaded video.
 */
export function cameraOptions(files: RouteFile[], demo = false): (CameraOption & { corner?: CameraOption })[] {
  return cameraNames.flatMap(([name, label, kind]) => {
    const selected = cameraFiles(files, name)
    if (!selected.length && !demo) return []
    const own = demo ? selected : selected.filter((file) => file.name === name)
    const option: CameraOption & { corner?: CameraOption } = { name, label, kind, files: selected }
    option.corner = own.length === selected.length ? option : own.length ? { name, label, kind, files: own } : undefined
    return [option]
  })
}
