import type { PlaybackFile } from './route-playback.ts'

type Box = { type: string; start: number; end: number }
const invalid = () => new Error('The recording has invalid MP4 track metadata.')

// CENC manifests identify the primary video codec. A recording may also have
// an AAC track. MSE needs every multiplexed codec, even when playback is muted.
// Inspect only the initialization fragment (after the caller verifies it).
export function mp4AudioCodecs(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))
  const boxes = (start: number, end: number): Box[] => {
    if (start > end || end > bytes.length) throw invalid()
    const result: Box[] = []
    while (start < end) {
      if (end - start < 8) throw invalid()
      let size = view.getUint32(start)
      let header = 8
      if (size === 1) {
        if (end - start < 16) throw invalid()
        size = Number(view.getBigUint64(start + 8))
        header = 16
      } else if (size === 0) size = end - start
      if (!Number.isSafeInteger(size) || size < header || size > end - start) throw invalid()
      result.push({ type: text(start + 4, 4), start: start + header, end: start + size })
      start += size
    }
    return result
  }
  const descriptor = (start: number, end: number) => {
    if (start >= end) throw invalid()
    const tag = bytes[start++]
    let size = 0
    let done = false
    for (let index = 0; index < 4; index++) {
      if (start >= end) throw invalid()
      const value = bytes[start++]
      size = size * 128 + (value & 127)
      if (!(value & 128)) {
        done = true
        break
      }
    }
    if (!done || start + size > end) throw invalid()
    return { tag, start, end: start + size }
  }
  const aac = (esds: Box) => {
    const es = descriptor(esds.start + 4, esds.end)
    if (es.tag !== 3 || es.end - es.start < 3) throw invalid()
    const flags = bytes[es.start + 2]
    let offset = es.start + 3 + (flags & 0x80 ? 2 : 0)
    if (flags & 0x40) {
      if (offset >= es.end) throw invalid()
      offset += bytes[offset] + 1
    }
    if (flags & 0x20) offset += 2
    const config = descriptor(offset, es.end)
    if (config.tag !== 4 || config.end - config.start < 13) throw invalid()
    if (bytes[config.start] !== 0x40) throw new Error('This recording contains an unsupported audio format. Choose another camera.')
    const specific = descriptor(config.start + 13, config.end)
    if (specific.tag !== 5 || specific.end - specific.start < 2) throw invalid()
    let objectType = bytes[specific.start] >> 3
    if (objectType === 31) objectType = 32 + ((bytes[specific.start] & 7) << 3) + (bytes[specific.start + 1] >> 5)
    if (!objectType) throw invalid()
    return `mp4a.40.${objectType}`
  }
  const codecs = new Set<string>()
  const walk = (start: number, end: number, depth: number) => {
    if (depth > 12) throw invalid()
    for (const box of boxes(start, end)) {
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(box.type)) walk(box.start, box.end, depth + 1)
      else if (box.type === 'stsd') {
        if (box.end - box.start < 8) throw invalid()
        const entries = boxes(box.start + 8, box.end)
        if (view.getUint32(box.start + 4) !== entries.length) throw invalid()
        for (const entry of entries) {
          if (!['mp4a', 'enca'].includes(entry.type)) continue
          if (entry.end - entry.start < 28) throw invalid()
          const version = view.getUint16(entry.start + 8)
          if (version > 1) throw new Error('This recording uses an unsupported audio sample entry.')
          const children = boxes(entry.start + 28 + (version === 1 ? 16 : 0), entry.end)
          const esds = children.find((child) => child.type === 'esds')
          if (!esds) throw invalid()
          codecs.add(aac(esds))
        }
      }
    }
  }
  walk(0, bytes.length, 0)
  return [...codecs]
}

export function withMp4Audio(files: PlaybackFile[]): PlaybackFile[] {
  return files.map((file) => {
    let init: { offset: number; bytes: Uint8Array } | undefined
    return {
      ...file,
      manifest: async (signal, timingOnly) => {
        const manifest = await file.manifest(signal, timingOnly)
        if (timingOnly) return manifest
        const fragment = manifest.fragments[0]
        if (fragment?.kind !== 'init') throw invalid()
        const bytes = init?.bytes ?? (await file.read(fragment, signal))
        signal.throwIfAborted()
        init = { offset: fragment.offset, bytes }
        const codecs = [manifest.codec, ...mp4AudioCodecs(bytes)]
        return { ...manifest, contentType: `video/mp4; codecs="${codecs.join(', ')}"` }
      },
      read: async (fragment, signal) => {
        signal.throwIfAborted()
        if (fragment.kind === 'init' && init?.offset === fragment.offset) return init.bytes
        return file.read(fragment, signal)
      },
    }
  })
}
