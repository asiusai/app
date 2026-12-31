import { memo, useEffect, useRef, useState } from 'react'
import type { RouteClip } from './route-location.ts'
import type { routeJourney } from './route-journey.ts'

const label = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
export function clipBounds(clip: RouteClip, base: number, duration: number) {
  const start = Math.min(Math.max(base, clip.start ?? base), base + Math.max(0, duration - 0.1))
  const end = Math.min(base + duration, Math.max(start + 0.1, clip.end ?? base + duration))
  return { start, end }
}
export function RouteTimeline({
  duration,
  time,
  base,
  intervals,
  clip,
  trimming = false,
  onClip,
  onSeek,
}: {
  duration: number
  time: number
  base: number
  intervals: ReturnType<typeof routeJourney>['intervals']
  clip: RouteClip
  /** Shows the clip start and end handles. Otherwise the timeline only seeks. */
  trimming?: boolean
  onClip: (clip: RouteClip) => void
  onSeek: (seconds: number) => void
}) {
  const element = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<RouteClip>()
  const drag = useRef<{ side: 'start' | 'end'; start: number; end: number } | undefined>(undefined)
  // biome-ignore lint/correctness/useExhaustiveDependencies: URL navigation commits or resets the local drag preview.
  useEffect(() => setDraft(undefined), [clip.start, clip.end])
  const bounds = clipBounds(draft ?? clip, base, duration)
  const percent = (value: number) => (duration ? ((value - base) / duration) * 100 : 0)
  const update = (side: 'start' | 'end', value: number) => {
    const current = drag.current ?? bounds
    const next = side === 'start' ? { start: Math.max(base, Math.min(value, current.end - 0.1)), end: current.end } : { start: current.start, end: Math.min(base + duration, Math.max(value, current.start + 0.1)) }
    drag.current = { side, ...next }
    setDraft(next)
    return next
  }
  const seekAt = (clientX: number) => {
    const rect = element.current!.getBoundingClientRect()
    onSeek(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration)
  }
  return (
    <div className="route-timeline" ref={element}>
      <RouteTimelineEvents duration={duration} intervals={intervals} />
      <div className="route-clip-mask" style={{ width: `${percent(bounds.start)}%` }} />
      <div className="route-clip-mask end" style={{ width: `${100 - percent(bounds.end)}%` }} />
      {/* Time still to play is dimmed. The round playhead grows while it is dragged. */}
      <span className="route-timeline-rest" style={{ left: `${duration ? Math.min(time / duration, 1) * 100 : 0}%` }} />
      <span className="route-timeline-cursor" style={{ left: `${duration ? Math.min(time / duration, 1) * 100 : 0}%` }} />
      <input
        className="route-seek"
        type="range"
        aria-label="Seek recording"
        aria-valuetext={label(time + base)}
        min={0}
        max={duration || 0}
        step={0.05}
        value={Math.min(time, duration)}
        onChange={(event) => onSeek(Number(event.target.value))}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.focus()
          event.currentTarget.setPointerCapture(event.pointerId)
          seekAt(event.clientX)
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekAt(event.clientX)
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        }}
      />
      {(trimming ? (['start', 'end'] as const) : []).map((side) => (
        <button
          key={side}
          type="button"
          className={`route-trim-handle ${side}`}
          role="slider"
          aria-label={`Clip ${side}`}
          aria-valuemin={base}
          aria-valuemax={base + duration}
          aria-valuenow={bounds[side]}
          aria-valuetext={label(bounds[side])}
          disabled={!duration}
          style={{ left: `clamp(3px, ${percent(bounds[side])}%, calc(100% - 3px))` }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { side, ...bounds }
            setDraft(bounds)
          }}
          onPointerMove={(event) => {
            if (drag.current?.side !== side || !event.currentTarget.hasPointerCapture(event.pointerId)) return
            const rect = element.current!.getBoundingClientRect()
            update(side, base + ((event.clientX - rect.left) / rect.width) * duration)
          }}
          onPointerUp={(event) => {
            if (!drag.current) return
            const { start, end } = drag.current
            event.currentTarget.releasePointerCapture(event.pointerId)
            drag.current = undefined
            onClip({ start, end })
          }}
          onPointerCancel={() => {
            drag.current = undefined
            setDraft(undefined)
          }}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const value = event.key === 'Home' ? base : event.key === 'End' ? base + duration : bounds[side] + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1)
            const next = update(side, value)
            drag.current = undefined
            onClip(next)
          }}
        />
      ))}
    </div>
  )
}

export const RouteTimelineEvents = memo(function RouteTimelineEvents({ duration, intervals, className = '' }: { duration: number; intervals: ReturnType<typeof routeJourney>['intervals']; className?: string }) {
  return (
    <div className={`route-timeline-events ${className}`} aria-hidden="true">
      {intervals.map((interval) => (
        <span
          key={interval.start}
          className={`state-${interval.state === 'override' ? 'disengaged' : interval.state}`}
          style={{ left: `${duration ? (interval.start / duration) * 100 : 0}%`, width: `${duration ? ((interval.end - interval.start) / duration) * 100 : 0}%` }}
        />
      ))}
    </div>
  )
})
