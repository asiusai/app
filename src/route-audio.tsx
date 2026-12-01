import type { RouteFile } from './storage/schema.ts'
import { storageVideoFiles, type RouteMediaClient } from './storage-video.ts'
import { RoutePlayback } from './route-playback.ts'
import { Volume2, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { IconButton } from './ui.tsx'

type AudioVideo = HTMLMediaElement & { audioTracks?: { length: number }; mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number }

export function RouteAudio({ video, storage, baseSegment = 0 }: { video: RefObject<HTMLVideoElement | null>; storage?: { client: RouteMediaClient; owner: string; files: RouteFile[] }; baseSegment?: number }) {
  const audio = useRef<HTMLAudioElement>(null)
  const client = storage?.client
  const owner = storage?.owner
  const hasStorage = !!storage
  const videoBase = useRef(baseSegment)
  videoBase.current = baseSegment
  const audioTracks = useRef(new Map<number, boolean>())
  const audioReady = useRef(false)
  const syncAudio = useRef(() => {})
  const previews = useMemo(() => (storage?.files ?? []).filter((file) => file.name === 'qcamera.mp4' && file.uploadedAt).sort((a, b) => a.segment - b.segment), [storage?.files])
  const media = hasStorage ? audio : video

  const [hasAudio, setHasAudio] = useState(false)
  const [muted, setMuted] = useState(true)
  const [volume, setVolume] = useState(1)
  useEffect(() => {
    if (!client || !owner || !audio.current || !previews.length) return
    const element = audio.current
    audioReady.current = false
    audioTracks.current.clear()
    const sources = storageVideoFiles(client, owner, previews).map((file) => ({
      ...file,
      manifest: async (signal: AbortSignal, timingOnly?: boolean) => {
        const result = await file.manifest(signal, timingOnly)
        if (!timingOnly) audioTracks.current.set(file.segment, /mp4a/.test(result.contentType))
        return result
      },
    }))
    const playback = new RoutePlayback(element, sources, () => {
      audioReady.current = false
      setHasAudio(false)
    })
    let alive = true
    const start = Math.max(0, (video.current?.currentTime ?? 0) + videoBase.current * 60 - previews[0].segment * 60)
    void playback
      .start(start)
      .then(() => {
        if (alive) {
          audioReady.current = true
          syncAudio.current()
        }
      })
      .catch(() => {
        if (alive) setHasAudio(false)
      })
    return () => {
      alive = false
      audioReady.current = false
      playback.destroy()
    }
  }, [client, owner, previews, video])
  useEffect(() => {
    const element = video.current
    const sound = audio.current
    if (!hasStorage || !element || !sound) return
    const sync = () => {
      const absolute = element.currentTime + baseSegment * 60
      const available = audioTracks.current.get(Math.floor(absolute / 60)) ?? false
      setHasAudio(available)
      const time = absolute - (previews[0]?.segment ?? 0) * 60
      if (!audioReady.current || time < 0 || element.seeking || element.readyState < 2) {
        sound.pause()
        return
      }
      // Small clock drift is normal between two media elements. Repeated seeks
      // flush decoded AAC and can sound like the volume is pumping.
      const drift = time - sound.currentTime
      if (!sound.seeking && Math.abs(drift) > 0.75) sound.currentTime = time
      const correction = Math.abs(drift) > 0.08 && Math.abs(drift) <= 0.75 ? Math.max(-0.03, Math.min(0.03, drift * 0.1)) : 0
      const rate = element.playbackRate * (1 + correction)
      if (Math.abs(sound.playbackRate - rate) > 0.001) sound.playbackRate = rate
      if (!element.paused && available) void sound.play().catch(() => {})
      else sound.pause()
    }
    const pause = () => sound.pause()
    const seek = () => {
      if (audioReady.current) sound.currentTime = Math.max(0, element.currentTime + baseSegment * 60 - (previews[0]?.segment ?? 0) * 60)
      sync()
    }
    syncAudio.current = sync
    element.addEventListener('seeked', seek)
    for (const event of ['timeupdate', 'playing', 'play', 'ratechange']) element.addEventListener(event, sync)
    for (const event of ['pause', 'waiting', 'seeking', 'emptied']) element.addEventListener(event, pause)
    sound.addEventListener('canplay', sync)
    sync()
    return () => {
      for (const event of ['timeupdate', 'playing', 'play', 'ratechange']) element.removeEventListener(event, sync)
      for (const event of ['pause', 'waiting', 'seeking', 'emptied']) element.removeEventListener(event, pause)
      element.removeEventListener('seeked', seek)
      sound.removeEventListener('canplay', sync)
      syncAudio.current = () => {}
      sound.pause()
    }
  }, [video, hasStorage, previews, baseSegment])
  useEffect(() => {
    const element = media.current as AudioVideo | null
    if (!element) return
    const detect = () => {
      if (!hasStorage) setHasAudio(Boolean(element.audioTracks?.length || element.mozHasAudio || element.webkitAudioDecodedByteCount))
    }
    const reset = () => setHasAudio(false)
    const changed = () => {
      setMuted(element.muted)
      setVolume(element.volume)
    }
    const events = ['loadedmetadata', 'loadeddata', 'progress', 'timeupdate']
    for (const event of events) element.addEventListener(event, detect)
    element.addEventListener('emptied', reset)
    element.addEventListener('volumechange', changed)
    detect()
    changed()
    return () => {
      for (const event of events) element.removeEventListener(event, detect)
      element.removeEventListener('emptied', reset)
      element.removeEventListener('volumechange', changed)
    }
  }, [media, hasStorage])
  return (
    <>
      {storage ? <audio ref={audio} muted preload="metadata" /> : null}
      {hasAudio ? (
        <div className="route-audio">
          <IconButton
            label={muted || volume === 0 ? 'Unmute recording' : 'Mute recording'}
            onClick={() => {
              const element = media.current!
              if (element.volume === 0) element.volume = 1
              element.muted = !(element.muted || volume === 0)
            }}
          >
            {muted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
          </IconButton>
          <input
            type="range"
            aria-label="Recording volume"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(event) => {
              const element = media.current!
              element.volume = Number(event.target.value)
              element.muted = element.volume === 0
            }}
          />
        </div>
      ) : null}
    </>
  )
}
