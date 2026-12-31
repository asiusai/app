import { useLayoutEffect, useRef, useState } from 'react'
import { useCurrentFrame, useDelayRender } from 'remotion'
import { canRenderMediaOnWeb, renderMediaOnWeb } from '@remotion/web-renderer'
import type { Input, InputVideoTrack, VideoSample } from 'mediabunny'
import type { RouteFile } from './storage/schema.ts'
import { storageVideoFiles } from './storage-video.ts'
import type { PlaybackFile } from './route-playback.ts'
import { recordingCodec } from './route-decoder.ts'
import { cameraKind } from './route-cameras.ts'
import { type RouteLog, type RouteLogFrame } from './route-log.ts'
import { routeOverlayFrame } from './route-overlay-frame.ts'
import { RouteVideoOverlay, routeDrivingTone } from './route-video-overlay.tsx'
import { insetMap, journeyPosition, type Journey } from './route-journey.ts'
import { mapAccessToken, mapApiUrl } from './mapbox.ts'
import type { ExportCamera, ExportView, RouteExportProps } from './route-export.tsx'
import './routes.css'

const FPS = 20
const BORDER: Record<string, string> = { engaged: '#17c55b', warning: '#ff8a00', error: '#e5484d' }

// Run at most `limit` tasks at once and keep the results in order.
async function mapLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await task(items[index])
      }
    }),
  )
  return results
}

type Loaded = { track: InputVideoTrack; origin: number; firstTimestamp: number; input: Input }
/** `software` forces HEVC to H.264 transcoding, after the browser's own decoder failed. */
type Part = { start: number; end: number; hevc: boolean; load: (software?: boolean) => Promise<Loaded> }
type Parts = { parts: Part[]; dispose: () => void }

// Recorded fragments are 2.4 s long and start with a keyframe. A part holds two of them, so a
// frame waits for one short part, not for a whole minute, and later parts load meanwhile.
const PART_FRAGMENTS = 2
const PARTS_AHEAD = 3

async function openTrack(blob: Blob) {
  const { Input, BlobSource, MP4 } = await import('mediabunny')
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('The recording contains no video track.')
  return { input, track }
}

// Converts HEVC parts of one camera to H.264 with one shared worker pool. Parts with the
// same HEVC setup convert at the same time once the pool is ready. A new setup restarts the
// pool, so it waits until running conversions are done.
function softwareConverter(signal: AbortSignal) {
  let pool: import('./route-hevc.ts').HevcPlayback | undefined
  let setup: { init: Uint8Array; ready: Promise<unknown> } | undefined
  let running: Promise<unknown>[] = []
  return {
    async convert(init: Uint8Array, fragments: Uint8Array[]) {
      const { HevcPlayback, sameBytes } = await import('./route-hevc.ts')
      // One worker per camera: exports run next to the page and must not use several GB.
      pool ??= new HevcPlayback({ workers: 1 })
      const transcoder = pool
      const same = setup && sameBytes(setup.init, init)
      const before = same ? setup!.ready : Promise.allSettled([setup?.ready, ...running])
      const job = before.then(async () => {
        const prepared = await transcoder.prepare(init, fragments[0], signal)
        const rest = await Promise.all(fragments.slice(1).map((fragment) => transcoder.transcode(fragment, signal)))
        return [prepared.bytes, prepared.media, ...rest]
      })
      const settled = job.catch(() => {})
      if (!same) {
        setup = { init, ready: settled }
        running = []
      }
      running.push(settled)
      return job
    },
    dispose: () => pool?.destroy(),
  }
}

// Parts of about five seconds, holding only the fragments the clip needs. Clear fragments
// come from the same verified decryption as playback. Browsers without HEVC, and browsers
// whose HEVC decoder fails, get the same software transcoding to H.264 that playback uses.
async function storageParts(files: PlaybackFile[], start: number, end: number, signal: AbortSignal): Promise<Parts> {
  const parts: Part[] = []
  const converter = softwareConverter(signal)
  for (const file of files) {
    if (file.segment * 60 >= end + 1 || (file.segment + 1) * 60 <= start - 1) continue
    const manifest = await file.manifest(signal)
    const media = manifest.fragments.filter((fragment) => fragment.kind === 'media')
    if (!media.length) continue
    const segmentStart = file.segment * 60 + (manifest.startOffsetMs ?? 0) / 1000
    const at = (index: number) => segmentStart + ((media[index].timeMs ?? 0) - (media[0].timeMs ?? 0)) / 1000
    const until = (index: number) => at(index) + (media[index].durationMs ?? 0) / 1000
    const first = Math.max(
      0,
      media.findLastIndex((_, index) => at(index) <= start),
    )
    const lastFound = media.findIndex((_, index) => until(index) >= end)
    const last = lastFound < 0 ? media.length - 1 : lastFound
    if (at(first) >= end || until(last) <= start) continue
    const hevc = recordingCodec(manifest.codec) === 'HEVC'
    // Parts of one segment share its init segment. Read it once.
    let init: Promise<Uint8Array> | undefined
    const readInit = () => {
      init ??= file.read(manifest.fragments[0], signal)
      return init
    }
    for (let from = first; from <= last; from += PART_FRAGMENTS) {
      const to = Math.min(last, from + PART_FRAGMENTS - 1)
      const chosen = media.slice(from, to + 1)
      parts.push({
        start: at(from),
        // Up to the next part, so no frame time falls between two parts.
        end: to < last ? at(to + 1) : until(to),
        hevc,
        load: async (software = false) => {
          const [head, ...bytes] = await Promise.all([readInit(), ...chosen.map((fragment) => file.read(fragment, signal))])
          signal.throwIfAborted()
          let opened = await openTrack(new Blob([head, ...bytes] as BlobPart[]))
          if (software || !(await opened.track.canDecode())) {
            opened.input.dispose()
            if (!hevc) throw new Error('This browser cannot decode this camera. Try another browser.')
            opened = await openTrack(new Blob((await converter.convert(head, bytes)) as BlobPart[]))
            if (!(await opened.track.canDecode())) throw new Error('This browser cannot decode the converted video.')
          }
          return { ...opened, origin: at(from), firstTimestamp: await opened.track.getFirstTimestamp() }
        },
      })
    }
  }
  return { parts, dispose: converter.dispose }
}

// Decodes one camera in order, at the clip's frame times. Each part is decoded once,
// and the next parts download (and convert) while this one decodes.
class CameraFrames {
  private index = -1
  private iterator?: AsyncGenerator<VideoSample | null>
  private readonly loads = new Map<number, Promise<Loaded>>()
  private partTimes: number[] = []
  private cursor = 0
  // Browser hardware decoders can fail mid-clip, for example an experimental Linux driver
  // under load. Each failure moves this camera one level down, at the same frame:
  // 0 the browser's choice, 1 its software decoder, 2 (HEVC) software conversion to H.264
  // decoded in software. Chromium has software H.264 everywhere but HEVC only in hardware.
  private level = 0
  constructor(
    private readonly source: Parts,
    private readonly times: number[],
  ) {
    this.prefetch(0)
  }

  private load(index: number) {
    let loaded = this.loads.get(index)
    const part = this.source.parts[index]
    if (!loaded && part) {
      loaded = part.load(this.level === 2)
      loaded.catch(() => {})
      this.loads.set(index, loaded)
    }
    return loaded
  }

  private prefetch(index: number) {
    for (let ahead = 0; ahead <= PARTS_AHEAD; ahead++) void this.load(index + ahead)
  }

  private drop(keep: (index: number) => boolean) {
    for (const [index, loaded] of this.loads) {
      if (keep(index)) continue
      this.loads.delete(index)
      void loaded.then(
        (value) => value.input.dispose(),
        () => {},
      )
    }
  }

  async size() {
    const loaded = await this.load(0)
    return loaded ? { width: loaded.track.displayWidth, height: loaded.track.displayHeight } : undefined
  }

  private async decode(index: number, from: number) {
    const loaded = (await this.load(index))!
    const { VideoSampleSink } = await import('mediabunny')
    void this.iterator?.return(undefined)
    this.iterator = new VideoSampleSink(loaded.track, this.level ? { hardwareAcceleration: 'prefer-software' } : undefined).samplesAtTimestamps(this.partTimes.slice(from).map((value) => loaded.firstTimestamp + value - loaded.origin))
    this.prefetch(index)
  }

  /** The frame shown at `time`. Callers ask for the clip's times in order and close each frame. */
  async frame(time: number): Promise<VideoSample | null> {
    const parts = this.source.parts
    let index = -1
    if (this.index >= 0 && this.index < parts.length && time >= parts[this.index]!.start && time < parts[this.index]!.end) {
      index = this.index
    } else if (this.index + 1 >= 0 && this.index + 1 < parts.length && time >= parts[this.index + 1]!.start && time < parts[this.index + 1]!.end) {
      index = this.index + 1
    } else {
      index = parts.findIndex((part) => time >= part.start && time < part.end)
    }
    if (index < 0) return null
    const part = this.source.parts[index]
    if (index !== this.index) {
      this.drop((other) => other >= index)
      this.index = index
      this.partTimes = this.times.filter((value) => value >= part.start && value < part.end)
      this.cursor = 0
      await this.decode(index, 0)
    }
    for (;;) {
      try {
        const sample = (await this.iterator!.next()).value ?? null
        this.cursor++
        return sample
      } catch (error) {
        if (this.level >= (part.hevc ? 2 : 1)) throw error
        this.level++
        // Converted parts replace the loaded HEVC parts.
        if (this.level === 2) this.drop(() => false)
        await this.decode(index, this.cursor)
      }
    }
  }

  dispose() {
    void this.iterator?.return(undefined)
    this.drop(() => false)
    this.source.dispose()
  }
}

type MapSizes = typeof insetMap

// The route map for exports: raster tiles, the recorded path, and the playhead, drawn on a canvas.
// `inset` draws the bottom corner map with the playback sizes.
class MapFrames {
  private constructor(
    private readonly background: HTMLCanvasElement,
    private readonly point: (time: number) => [number, number] | undefined,
    private readonly sizes: MapSizes,
  ) {}

  static async create(journey: Journey, width: number, height: number, signal: AbortSignal, inset = false) {
    const scale = Math.max(1, width / 400)
    const sizes: MapSizes = inset
      ? (Object.fromEntries(Object.entries(insetMap).map(([name, share]) => [name, share * width])) as MapSizes)
      : { padding: 14 * scale, line: 3 * scale, endpoint: 12 * scale, endpointBorder: 2 * scale, playhead: 17 * scale, playheadBorder: 3 * scale }
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width)
    canvas.height = Math.round(height)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#22262b'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const world = (latitude: number, longitude: number): [number, number] => [(longitude + 180) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360)) / Math.PI) / 2]
    const points = journey.gps.map((point) => world(point.latitude, point.longitude))
    if (!points.length) return new MapFrames(canvas, () => undefined, sizes)
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity
    for (const [x, y] of points) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const padding = sizes.padding
    const fit = (span: number, size: number) => (span > 0 ? Math.log2((size - 2 * padding) / (span * 512)) : 16)
    const zoom = Math.min(16, fit(maxX - minX, canvas.width), fit(maxY - minY, canvas.height))
    const worldSize = 512 * 2 ** zoom
    const [centerX, centerY] = [(minX + maxX) / 2, (minY + maxY) / 2]
    const pixel = ([x, y]: [number, number]): [number, number] => [(x - centerX) * worldSize + canvas.width / 2, (y - centerY) * worldSize + canvas.height / 2]
    // Tiles one zoom level finer than the view, drawn smaller, stay sharp.
    const tileZoom = Math.max(0, Math.min(19, Math.ceil(zoom)))
    const tiles = 2 ** tileZoom
    const tileSize = worldSize / tiles
    const left = Math.floor((centerX - canvas.width / 2 / worldSize) * tiles)
    const right = Math.floor((centerX + canvas.width / 2 / worldSize) * tiles)
    const top = Math.floor((centerY - canvas.height / 2 / worldSize) * tiles)
    const bottom = Math.floor((centerY + canvas.height / 2 / worldSize) * tiles)
    const wanted: [number, number][] = []
    for (let x = left; x <= right; x++) for (let y = Math.max(0, top); y <= Math.min(tiles - 1, bottom); y++) wanted.push([x, y])
    if (mapAccessToken && wanted.length <= 64)
      await mapLimit(wanted, 6, async ([x, y]) => {
        try {
          const wrapped = ((x % tiles) + tiles) % tiles
          const response = await fetch(`${mapApiUrl}/styles/v1/mapbox/dark-v11/tiles/512/${tileZoom}/${wrapped}/${y}?access_token=${mapAccessToken}`, { signal })
          if (!response.ok) return
          const image = await createImageBitmap(await response.blob())
          const [px, py] = pixel([x / tiles, y / tiles])
          context.drawImage(image, px, py, tileSize, tileSize)
          image.close()
        } catch {
          // Keep the path visible when tiles fail.
        }
      })
    signal.throwIfAborted()
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.strokeStyle = '#3889ff'
    context.lineWidth = sizes.line
    for (const path of journey.paths) {
      if (path.length < 2) continue
      context.beginPath()
      for (const [index, point] of path.entries()) {
        const [x, y] = pixel(world(point.latitude, point.longitude))
        if (index) context.lineTo(x, y)
        else context.moveTo(x, y)
      }
      context.stroke()
    }
    for (const [point, color] of [
      [journey.gps[0], '#34d399'],
      [journey.gps.at(-1)!, '#f4f4f5'],
    ] as const) {
      const [x, y] = pixel(world(point.latitude, point.longitude))
      context.beginPath()
      context.arc(x, y, (sizes.endpoint - sizes.endpointBorder) / 2, 0, Math.PI * 2)
      context.fillStyle = color
      context.fill()
      context.lineWidth = sizes.endpointBorder
      context.strokeStyle = '#15171c'
      context.stroke()
    }
    return new MapFrames(
      canvas,
      (time) => {
        const point = journeyPosition(journey.gps, time)
        return point ? pixel(world(point.latitude, point.longitude)) : undefined
      },
      sizes,
    )
  }

  /** Draws the map at route time `time` (seconds from the first exported segment's start). */
  draw(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, time: number) {
    const sx = width / this.background.width,
      sy = height / this.background.height
    context.drawImage(this.background, x, y, width, height)
    const point = this.point(time)
    if (!point) return
    context.beginPath()
    context.arc(x + point[0] * sx, y + point[1] * sy, ((this.sizes.playhead - this.sizes.playheadBorder) / 2) * sx, 0, Math.PI * 2)
    context.fillStyle = '#3b82f6'
    context.fill()
    context.lineWidth = this.sizes.playheadBorder * sx
    context.strokeStyle = '#fff'
    context.stroke()
  }
}

function drawFit(context: CanvasRenderingContext2D, sample: VideoSample, x: number, y: number, width: number, height: number, cover: boolean) {
  const ratio = sample.displayWidth / sample.displayHeight
  if (cover) {
    const sourceWidth = Math.min(sample.displayWidth, sample.displayHeight * (width / height))
    const sourceHeight = sourceWidth / (width / height)
    sample.draw(context, (sample.displayWidth - sourceWidth) / 2, (sample.displayHeight - sourceHeight) / 2, sourceWidth, sourceHeight, x, y, width, height)
    return
  }
  const fitWidth = Math.min(width, height * ratio),
    fitHeight = fitWidth / ratio
  sample.draw(context, x + (width - fitWidth) / 2, y + (height - fitHeight) / 2, fitWidth, fitHeight)
}

function roundRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath()
  context.roundRect(x, y, width, height, radius)
}

export async function renderRoute(props: RouteExportProps, signal: AbortSignal, onProgress: (progress: number) => void) {
  const { camera, storage, start, end, rate, overlays, loadLog, summary } = props
  const sources: CameraFrames[] = []
  try {
    if (![start, end, rate].every(Number.isFinite) || end <= start || rate <= 0) throw new Error('Select a playable clip first.')
    const frames = Math.max(1, Math.ceil(((end - start) / rate) * FPS))
    const times = Array.from({ length: frames }, (_, index) => Math.min(end - 0.001, start + (index / FPS) * rate))
    const base = (camera.files[0]?.segment ?? 0) * 60
    const cameraFrames = async (source: ExportCamera) => {
      const parts = await storageParts(storageVideoFiles(storage!.client, storage!.owner, source.files as RouteFile[]), start, end, signal)
      const result = new CameraFrames(parts, times)
      sources.push(result)
      return result
    }
    if (!storage) throw new Error('Upload the recording before exporting.')
    // The clip has the Main camera's footage size, also when the map is Main.
    const footage = await cameraFrames(camera)
    const main = props.mainMap ? undefined : footage
    const size = await footage.size()
    if (!size) throw new Error('The selected range contains no video. Select a range with recorded footage.')
    const width = Math.floor(size.width / 2) * 2
    const height = Math.floor(size.height / 2) * 2
    const support = await canRenderMediaOnWeb({ container: 'mp4', videoCodec: 'h264', width, height, muted: true })
    if (!support.canRender) throw new Error('This browser cannot export H.264 MP4. Try a browser with WebCodecs support.')
    // The player's geometry as shares of the width, so the clip looks like the player:
    // bottom views 28% wide and 16:9, inset by the HUD padding, rounded frame and border.
    const pad = width * 0.017
    const insetWidth = width * 0.28,
      insetHeight = (insetWidth * 9) / 16
    const radius = width * 0.01
    const frameRadius = width * 0.022
    const line = width * 0.0042
    const journey = props.journey
    const mapMain = props.mainMap && journey?.gps.length ? await MapFrames.create(journey, width, height, signal) : undefined
    const insets = await Promise.all(
      (['left', 'right'] as const).map(async (side) => {
        const view: ExportView | undefined = props.insets?.[side]
        if (!view) return undefined
        const x = side === 'left' ? pad : width - pad - insetWidth
        const rect = { x, y: height - pad - insetHeight, width: insetWidth, height: insetHeight }
        if (view.kind === 'map') return journey?.gps.length ? { rect, map: await MapFrames.create(journey, insetWidth * 2, insetHeight * 2, signal, true) } : undefined
        return { rect, camera: await cameraFrames(view.camera) }
      }),
    )
    // Overlay logs by segment. The next segment's log loads while this one draws.
    const logs = new Map<number, Promise<RouteLog>>()
    const fetchLog = (segment: number) => {
      let log = logs.get(segment)
      if (!log) {
        log = (async () => {
          const value = await loadLog?.(segment, signal)
          signal.throwIfAborted()
          if (!value) throw new Error(`Overlay data for segment ${segment} is not uploaded. Upload its log or turn overlays off.`)
          return value
        })()
        log.catch(() => {})
        logs.set(segment, log)
      }
      return log
    }
    const overlayLog = (segment: number) => {
      if (!overlays) return Promise.resolve(undefined)
      for (const key of logs.keys()) if (key < segment) logs.delete(key)
      if ((segment + 1) * 60 < end) void fetchLog(segment + 1)
      return fetchLog(segment)
    }
    await overlayLog(Math.floor(start / 60))
    const kindBySegment = new Map<number, 'road' | 'wideRoad' | 'driver'>()
    for (const file of camera.files) {
      if (!kindBySegment.has(file.segment)) kindBySegment.set(file.segment, cameraKind((file as RouteFile).name))
    }
    const defaultKind = cameraKind(camera.name)
    const kindAt = (time: number) => kindBySegment.get(Math.floor(time / 60)) ?? defaultKind
    const Composition = () => {
      const index = useCurrentFrame()
      const baseCanvas = useRef<HTMLCanvasElement>(null)
      const topCanvas = useRef<HTMLCanvasElement>(null)
      const baseCtxRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; shade: CanvasGradient } | null>(null)
      const topCtxRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>(null)
      const { delayRender, continueRender, cancelRender } = useDelayRender()
      const [prepared, setPrepared] = useState<{ index: number; handle: number; telemetry?: RouteLogFrame; camera: 'road' | 'wideRoad' | 'driver' }>()
      useLayoutEffect(() => {
        const handle = delayRender('Decode route frame')
        let alive = true
        void (async () => {
          const absolute = times[index]
          const log = await overlayLog(Math.floor(absolute / 60))
          const kind = kindAt(absolute)
          const telemetry = routeOverlayFrame(log, kind, absolute, summary)
          const sample = await main?.frame(absolute)
          const insetSamples = await Promise.all(insets.map((inset) => inset?.camera?.frame(absolute)))
          if (!alive) {
            sample?.close()
            for (const value of insetSamples) value?.close()
            return
          }
          const baseEl = baseCanvas.current!
          if (!baseCtxRef.current || baseCtxRef.current.canvas !== baseEl) {
            const ctx = baseEl.getContext('2d')!
            const shade = ctx.createLinearGradient(0, 0, 0, height)
            shade.addColorStop(0, '#00000066')
            shade.addColorStop(0.26, '#00000000')
            shade.addColorStop(0.7, '#00000000')
            shade.addColorStop(1, '#00000059')
            baseCtxRef.current = { canvas: baseEl, ctx, shade }
          }
          const { ctx: context, shade } = baseCtxRef.current
          context.fillStyle = '#000'
          context.fillRect(0, 0, width, height)
          context.save()
          roundRect(context, 0, 0, width, height, frameRadius)
          context.clip()
          if (sample) drawFit(context, sample, 0, 0, width, height, false)
          else mapMain?.draw(context, 0, 0, width, height, absolute - base)
          sample?.close()
          // Shade at the top and bottom, as in the player, so the HUD stays readable.
          context.fillStyle = shade
          context.fillRect(0, 0, width, height)
          context.restore()
          const topEl = topCanvas.current!
          if (!topCtxRef.current || topCtxRef.current.canvas !== topEl) {
            topCtxRef.current = { canvas: topEl, ctx: topEl.getContext('2d')! }
          }
          const top = topCtxRef.current.ctx
          top.clearRect(0, 0, width, height)
          for (const [position, inset] of insets.entries()) {
            if (!inset) continue
            const { x, y, width: w, height: h } = inset.rect
            const frame = insetSamples[position]
            if (inset.camera && !frame) continue
            top.save()
            roundRect(top, x, y, w, h, radius)
            top.clip()
            top.fillStyle = '#000'
            top.fillRect(x, y, w, h)
            if (frame) drawFit(top, frame, x, y, w, h, true)
            else inset.map?.draw(top, x, y, w, h, absolute - base)
            top.restore()
            roundRect(top, x + 0.5, y + 0.5, w - 1, h - 1, radius)
            top.lineWidth = Math.max(1, width / 1000)
            top.strokeStyle = '#ffffff59'
            top.stroke()
            frame?.close()
          }
          const tone = overlays ? routeDrivingTone(telemetry) : undefined
          if (tone) {
            roundRect(top, line / 2, line / 2, width - line, height - line, frameRadius - line / 2)
            top.lineWidth = line
            top.strokeStyle = BORDER[tone]
            top.stroke()
          }
          setPrepared({ index, handle, camera: kind, telemetry })
        })().catch((error) => {
          if (alive) cancelRender(error)
        })
        return () => {
          alive = false
          continueRender(handle)
        }
      }, [index, delayRender, continueRender, cancelRender])
      useLayoutEffect(() => {
        if (prepared?.index === index) continueRender(prepared.handle)
      }, [prepared, index, continueRender])
      return (
        <div className="route-video-frame" style={{ width, height, position: 'relative', borderRadius: 0, background: '#000' }}>
          <canvas ref={baseCanvas} width={width} height={height} style={{ position: 'absolute', inset: 0 }} />
          {overlays && prepared?.index === index ? (
            <div className="route-player" style={{ position: 'absolute', inset: 0, width, height, background: 'transparent' }}>
              <RouteVideoOverlay frame={prepared.telemetry} camera={prepared.camera} width={width} height={height} telemetryLoaded roadGraphics={!props.mainMap} />
            </div>
          ) : null}
          <canvas ref={topCanvas} width={width} height={height} style={{ position: 'absolute', inset: 0 }} />
        </div>
      )
    }
    const result = await renderMediaOnWeb({
      composition: { id: 'DriveClip', component: Composition, width, height, fps: FPS, durationInFrames: frames },
      container: 'mp4',
      videoCodec: 'h264',
      muted: true,
      signal,
      // Parts load ahead, so frames rarely wait. A slow connection still gets two minutes per frame.
      delayRenderTimeoutInMilliseconds: 120_000,
      onProgress: ({ progress }) => onProgress(progress * 100),
    })
    return await result.getBlob()
  } finally {
    for (const source of sources) source.dispose()
  }
}
