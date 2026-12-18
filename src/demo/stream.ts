import { loadDemoLog, loadDemoCan } from './log.ts'
import { DemoCan } from './can.ts'
import { routeLogFrame, type RouteLogFrame } from '../route-log.ts'
import { waitForIceGathering, type CameraName } from '../webrtc.ts'
import { demoDeviceFiles } from './files.ts'

// The cameras show the demo drive's road, wide, and cabin videos.
const sources: Record<CameraName, string> = { road: '0/fcamera.mp4', wideRoad: '0/ecamera.mp4', driver: '0/dcamera.mp4' }
type Request = { sdp: string; cameras: CameraName[]; bridgeServicesOut: string[] }

/** `driveTime` gives the device's drive time in seconds: the cameras start there. */
export async function createDemoStream(
  request: Request,
  cleanups: Set<() => void>,
  getState: (id: number, recorded: RouteLogFrame | undefined, camera: CameraName) => Promise<unknown>,
  driveTime: () => number = () => 0,
) {
  const abort = new AbortController()
  const videos: Partial<Record<CameraName, HTMLVideoElement>> = {}
  const pc = new RTCPeerConnection({ iceServers: [] })
  let stream: MediaStream | undefined
  let frame = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let closed = false
  const urls: string[] = []
  const cleanup = () => {
    if (closed) return
    closed = true
    abort.abort()
    cancelAnimationFrame(frame)
    clearInterval(timer)
    for (const video of Object.values(videos)) {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
    for (const url of urls) URL.revokeObjectURL(url)
    stream?.getTracks().forEach((track) => track.stop())
    pc.close()
    cleanups.delete(cleanup)
  }
  cleanups.add(cleanup)
  try {
    const [log, canLog] = await Promise.all([request.cameras.length ? loadDemoLog(abort.signal) : undefined, request.bridgeServicesOut.includes('can') ? loadDemoCan(abort.signal) : undefined])
    abort.signal.throwIfAborted()
    const can = canLog ? new DemoCan(canLog) : undefined
    let camera: CameraName = request.cameras[0] ?? 'wideRoad'
    let drawnCamera = camera
    let overlay: RouteLogFrame | undefined
    if (request.cameras.length) {
      await Promise.all(
        Object.entries(sources).map(async ([name, source]) => {
          const clear = await demoDeviceFiles.video(source)
          abort.signal.throwIfAborted()
          const video = document.createElement('video')
          videos[name as CameraName] = video
          video.muted = true
          video.loop = true
          video.playsInline = true
          video.preload = 'auto'
          await new Promise<void>((resolve, reject) => {
            const finish = (error?: Error) => {
              clearTimeout(timeout)
              video.onloadeddata = video.onerror = null
              abort.signal.removeEventListener('abort', cancel)
              error ? reject(error) : resolve()
            }
            const cancel = () => finish(new Error('Demo stream closed'))
            const timeout = setTimeout(() => finish(new Error('Demo camera did not load')), 15000)
            video.onloadeddata = () => finish()
            video.onerror = () => finish(new Error('Could not load the demo camera. Check your internet connection and try again.'))
            abort.signal.addEventListener('abort', cancel, { once: true })
            const url = URL.createObjectURL(clear)
            urls.push(url)
            video.src = url
          })
        }),
      )
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not initialize the demo camera')
      const draw = () => {
        const video = videos[camera]!
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            canvas.width = video.videoWidth
            canvas.height = video.videoHeight
          }
          context.drawImage(video, 0, 0)
          drawnCamera = camera
          overlay = camera === 'driver' || !log ? undefined : routeLogFrame(log, camera, video.currentTime)
        }
        frame = requestAnimationFrame(draw)
      }
      draw()
      stream = canvas.captureStream(20)
      for (const track of stream.getVideoTracks()) pc.addTrack(track, stream)
    }
    let started = false
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected' && !started) {
        started = true
        for (const video of Object.values(videos)) {
          video.currentTime = driveTime() % video.duration || 0
          void video.play().catch(cleanup)
        }
      }
      if (['closed', 'failed', 'disconnected'].includes(pc.connectionState)) cleanup()
    }
    pc.ondatachannel = ({ channel }) => {
      channel.addEventListener('close', cleanup, { once: true })
      channel.onopen = () => {
        if (request.bridgeServicesOut.includes('carParams')) channel.send(JSON.stringify({ type: 'carParams', valid: true, data: { carFingerprint: canLog?.fingerprint || 'TESLA_MODEL_3' } }))
        if (!can) return
        const origin = performance.now()
        timer = setInterval(() => {
          if (channel.readyState !== 'open' || channel.bufferedAmount > 262144) return
          for (let count = 0; count < 8; count++) {
            const packet = can.next((performance.now() - origin) / 1000)
            if (!packet) break
            channel.send(JSON.stringify(packet))
          }
        }, 10)
      }
      channel.onmessage = async (event) => {
        try {
          const message = JSON.parse(event.data instanceof Blob ? await event.data.text() : String(event.data))
          if (message.type === 'canAck') can?.ack(message.sequence)
          if (message.type === 'inCarState' && typeof message.id === 'number') {
            const state = await getState(message.id, overlay, drawnCamera)
            if (channel.readyState === 'open') channel.send(JSON.stringify({ ...(state as object), type: 'inCarState' }))
          }
          if (message.type === 'livestreamCameraSwitch' && message.data?.camera in videos) camera = message.data.camera
        } catch {
          cleanup()
        }
      }
    }
    await pc.setRemoteDescription({ type: 'offer', sdp: request.sdp })
    await pc.setLocalDescription(await pc.createAnswer())
    await waitForIceGathering(pc)
    abort.signal.throwIfAborted()
    if (!pc.localDescription?.sdp) throw new Error('Could not create the demo stream answer')
    return { type: 'answer' as const, sdp: pc.localDescription.sdp }
  } catch (error) {
    cleanup()
    throw error
  }
}
