import { useEffect, useRef, useState, type RefObject } from 'react'
import type { RouteFile } from './storage/schema.ts'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'
import { RoutePlayback } from './route-playback.ts'
import { fetchDemoAsset } from './demo-asset.ts'

type Props = {
  video: RefObject<HTMLVideoElement | null>
  camera: { name: string; label: string; kind: string; files: RouteFile[] }
  storage?: { client: RouteMediaClient; owner: string }
  demo?: boolean
  baseSegment: number
  softwareHevc: boolean
}

export function RouteSecondaryVideo({ video, camera, storage, demo, baseSegment, softwareHevc }: Props) {
  const secondary = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState('')
  const [available, setAvailable] = useState(false)
  const client = storage?.client
  const owner = storage?.owner
  useEffect(() => {
    const main = video.current
    const element = secondary.current
    if (!main || !element) return
    const abort = new AbortController()
    let playback: RoutePlayback | undefined
    let url: string | undefined
    let ready = false
    setError('')
    setAvailable(false)
    const origin = (camera.files[0]?.segment ?? 0) * 60
    const target = () => main.currentTime + baseSegment * 60 - origin
    const sync = () => {
      if (!ready) return
      const time = target()
      const present = demo ? time >= 0 && time < element.duration : camera.files.some((file) => file.segment === Math.floor((time + origin) / 60))
      if (!present) {
        setAvailable(false)
        element.pause()
        return
      }
      const drift = time - element.currentTime
      // Never display a future frame from a late-starting or missing fragment.
      setAvailable(element.readyState >= 2 && Math.abs(drift) <= 0.5)
      if (!element.seeking && Math.abs(drift) > 0.25) element.currentTime = Math.max(0, time)
      element.playbackRate = main.playbackRate * (Math.abs(drift) > 0.04 && Math.abs(drift) <= 0.25 ? 1 + Math.max(-0.03, Math.min(0.03, drift * 0.1)) : 1)
      if (!main.paused && !main.seeking && main.readyState >= 3) void element.play().catch(() => {})
      else element.pause()
    }
    const pause = () => element.pause()
    const seek = () => {
      if (ready) element.currentTime = Math.max(0, target())
      sync()
    }
    const fail = (cause: unknown) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    }
    const start = async () => {
      if (demo) {
        const path = camera.kind === 'driver' ? '/demo-driver.mp4' : camera.kind === 'wideRoad' ? '/demo-wide-road.mp4' : '/demo-road.mp4'
        const response = await fetchDemoAsset(path, { signal: abort.signal })
        const blob = await response.blob()
        abort.signal.throwIfAborted()
        url = URL.createObjectURL(blob)
        element.src = url
      } else if (client && owner) {
        playback = new RoutePlayback(element, storageVideoFiles(client, owner, camera.files), fail, { hevcDecoder: softwareHevc ? 'software' : 'auto' })
        await playback.start(Math.max(0, target()))
        if (abort.signal.aborted) return
        ready = true
        sync()
      }
    }
    const loaded = () => {
      ready = true
      seek()
    }
    element.addEventListener('loadedmetadata', loaded)
    element.addEventListener('canplay', sync)
    main.addEventListener('seeked', seek)
    for (const event of ['timeupdate', 'playing', 'play', 'ratechange']) main.addEventListener(event, sync)
    for (const event of ['pause', 'waiting', 'seeking', 'emptied']) main.addEventListener(event, pause)
    const timer = window.setInterval(sync, 100)
    void start().catch(fail)
    return () => {
      abort.abort()
      window.clearInterval(timer)
      element.removeEventListener('loadedmetadata', loaded)
      element.removeEventListener('canplay', sync)
      main.removeEventListener('seeked', seek)
      for (const event of ['timeupdate', 'playing', 'play', 'ratechange']) main.removeEventListener(event, sync)
      for (const event of ['pause', 'waiting', 'seeking', 'emptied']) main.removeEventListener(event, pause)
      element.pause()
      playback?.destroy()
      if (url) {
        element.removeAttribute('src')
        element.load()
        URL.revokeObjectURL(url)
      }
    }
  }, [video, camera, client, owner, demo, baseSegment, softwareHevc])
  return (
    <div className="route-secondary-video" hidden={!available && !error}>
      <video ref={secondary} playsInline muted aria-label={`Second video: ${camera.label}`} onError={() => setError('Could not load second video')} />
      {error ? <span role="status">Second video unavailable</span> : null}
    </div>
  )
}
