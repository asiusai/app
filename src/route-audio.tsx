import type { RouteFile } from './storage/schema.ts'
import { cachedAudioTrack, storageVideoFiles, subscribeAudioTracks, type RouteMediaClient } from './storage-video.ts'
import { RoutePlayback } from './route-playback.ts'
import { Volume2, VolumeX } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { IconButton } from './ui.tsx'

type AudioVideo = HTMLMediaElement & { audioTracks?: { length: number }; mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number }

export const RouteAudio = memo(function RouteAudio({
  video,
  storage,
  baseSegment = 0,
  clockIsPreview = false,
}: {
  video: RefObject<HTMLVideoElement | null>
  storage?: { client: RouteMediaClient; owner: string; files: RouteFile[] }
  baseSegment?: number
  clockIsPreview?: boolean
}) {
  const audio = useRef<HTMLAudioElement>(null)
  const client = storage?.client
  const owner = storage?.owner
  const hasStorage = !!storage
  // When the main video already plays qcamera.mp4, use its audio directly instead of running a duplicate RoutePlayback.
  const useVideoAudio = !hasStorage || clockIsPreview
  const videoBase = useRef(baseSegment)
  videoBase.current = baseSegment
  const audioTracks = useRef(new Map<number, boolean>())
  const audioReady = useRef(false)
  const syncAudio = useRef(() => {})
  const previews = useMemo(() => (storage?.files ?? []).filter((file) => file.name === 'qcamera.mp4' && file.uploadedAt).sort((a, b) => a.segment - b.segment), [storage?.files])
  const previewBySegment = useMemo(() => new Map(previews.map((file) => [file.segment, file])), [previews])
  const media = useVideoAudio ? video : audio

  const [hasAudio, setHasAudio] = useState(false)
  const [muted, setMuted] = useState(true)
  const [volume, setVolume] = useState(1)
  const [unlockedKey, setUnlockedKey] = useState<string>()
  const [activeSegment, setActiveSegment] = useState(baseSegment)
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const volumeRef = useRef(volume)
  volumeRef.current = volume
  const routeAudioKey = `${owner ?? ''}:${previews[0]?.path ?? ''}`
  const audioUnlocked = unlockedKey === routeAudioKey

  // Start the separate <audio> RoutePlayback only when playing a non-preview camera and the user unmutes.
  const needAudioPlayback = hasStorage && !clockIsPreview && previews.length > 0 && (audioUnlocked || (!muted && volume > 0))
  useEffect(() => {
    if (needAudioPlayback && !audioUnlocked) setUnlockedKey(routeAudioKey)
  }, [needAudioPlayback, audioUnlocked, routeAudioKey])

  // Keep <video> mute/volume aligned with whether it owns audio playback.
  useEffect(() => {
    const element = video.current
    if (!element) return
    if (useVideoAudio) {
      element.volume = volume
      element.muted = muted || volume === 0
    } else {
      element.muted = true
    }
  }, [video, useVideoAudio, muted, volume])

  // Track the active segment on <video> for lightweight audio-track detection.
  useEffect(() => {
    const element = video.current
    if (!hasStorage || !element) return
    const update = () => {
      const segment = Math.floor((element.currentTime + baseSegment * 60) / 60)
      setActiveSegment((previous) => (previous === segment ? previous : segment))
    }
    update()
    for (const event of ['loadedmetadata', 'timeupdate', 'seeked', 'playing']) element.addEventListener(event, update)
    return () => {
      for (const event of ['loadedmetadata', 'timeupdate', 'seeked', 'playing']) element.removeEventListener(event, update)
    }
  }, [video, hasStorage, baseSegment])

  // When using <video> directly or while <audio> playback is deferred (muted), detect audio from the cached/probed init fragment.
  useEffect(() => {
    if (!hasStorage || !client || !owner || needAudioPlayback) return
    const preview = previewBySegment.get(activeSegment)
    if (!preview) {
      setHasAudio(false)
      return
    }
    const cached = cachedAudioTrack(client, owner, preview.path)
    if (cached !== undefined) {
      setHasAudio(cached)
      return
    }
    const unsubscribe = subscribeAudioTracks(() => {
      const known = cachedAudioTrack(client, owner, preview.path)
      if (known !== undefined) setHasAudio(known)
    })
    if (clockIsPreview) {
      // <video> itself loads this qcamera.mp4 manifest and populates the cache.
      setHasAudio(false)
      return unsubscribe
    }
    // Non-preview camera while muted: probe only the init fragment to decide whether to show the unmute button.
    const abort = new AbortController()
    void storageVideoFiles(client, owner, [preview])[0]!
      .manifest(abort.signal)
      .then((manifest) => {
        if (!abort.signal.aborted) setHasAudio(/mp4a/.test(manifest.contentType))
      })
      .catch(() => {
        if (!abort.signal.aborted) setHasAudio(false)
      })
    return () => {
      abort.abort()
      unsubscribe()
    }
  }, [hasStorage, client, owner, needAudioPlayback, clockIsPreview, previewBySegment, activeSegment])

  useEffect(() => {
    if (!needAudioPlayback || !client || !owner || !audio.current || !previews.length) return
    const element = audio.current
    element.volume = volumeRef.current
    element.muted = mutedRef.current || volumeRef.current === 0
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
  }, [needAudioPlayback, client, owner, previews, video])

  useEffect(() => {
    const element = video.current
    const sound = audio.current
    if (!needAudioPlayback || !element || !sound) return
    const sync = () => {
      const absolute = element.currentTime + baseSegment * 60
      const segment = Math.floor(absolute / 60)
      const preview = previewBySegment.get(segment)
      const available = audioTracks.current.get(segment) ?? (preview && client && owner ? cachedAudioTrack(client, owner, preview.path) : undefined) ?? false
      setHasAudio(available)
      const time = absolute - (previews[0]?.segment ?? 0) * 60
      if (!audioReady.current || time < 0 || element.seeking || element.readyState < 2 || sound.muted || sound.volume === 0) {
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
    sound.addEventListener('volumechange', sync)
    sync()
    return () => {
      for (const event of ['timeupdate', 'playing', 'play', 'ratechange']) element.removeEventListener(event, sync)
      for (const event of ['pause', 'waiting', 'seeking', 'emptied']) element.removeEventListener(event, pause)
      element.removeEventListener('seeked', seek)
      sound.removeEventListener('canplay', sync)
      sound.removeEventListener('volumechange', sync)
      syncAudio.current = () => {}
      sound.pause()
    }
  }, [video, needAudioPlayback, previews, previewBySegment, client, owner, baseSegment])

  useEffect(() => {
    const element = media.current as AudioVideo | null
    if (!element) return
    const detect = () => {
      if (!hasStorage) setHasAudio(Boolean(element.audioTracks?.length || element.mozHasAudio || element.webkitAudioDecodedByteCount))
    }
    const reset = () => {
      if (!hasStorage) setHasAudio(false)
    }
    const changed = () => {
      setMuted(element.muted)
      setVolume(element.volume)
    }
    const events = ['loadedmetadata', 'loadeddata', 'progress', 'timeupdate']
    for (const event of events) element.addEventListener(event, detect)
    element.addEventListener('emptied', reset)
    element.addEventListener('volumechange', changed)
    detect()
    return () => {
      for (const event of events) element.removeEventListener(event, detect)
      element.removeEventListener('emptied', reset)
      element.removeEventListener('volumechange', changed)
    }
  }, [media, hasStorage])

  return (
    <>
      {storage && !clockIsPreview ? <audio ref={audio} muted preload="metadata" /> : null}
      {hasAudio ? (
        <div className="route-audio">
          <IconButton
            label={muted || volume === 0 ? 'Unmute recording' : 'Mute recording'}
            onClick={() => {
              const element = media.current!
              const nextMuted = !(muted || volume === 0)
              const nextVolume = volume === 0 && !nextMuted ? 1 : volume
              element.volume = nextVolume
              element.muted = nextMuted
              setVolume(nextVolume)
              setMuted(nextMuted)
              if (!nextMuted && !useVideoAudio) setUnlockedKey(routeAudioKey)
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
              const nextVolume = Number(event.target.value)
              const nextMuted = nextVolume === 0
              element.volume = nextVolume
              element.muted = nextMuted
              setVolume(nextVolume)
              setMuted(nextMuted)
              if (!nextMuted && !useVideoAudio) setUnlockedKey(routeAudioKey)
            }}
          />
        </div>
      ) : null}
    </>
  )
})
