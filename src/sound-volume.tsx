import { useEffect, useRef, useState } from 'react'

export function SoundVolume({ value, disabled, supported, save }: {
  value: unknown
  disabled: boolean
  supported: boolean
  save: (value: number) => Promise<string>
}) {
  const savedValue = typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 100 ? value : 80
  const [volume, setVolume] = useState(savedValue)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState(false)
  const dirty = useRef(false)
  const pending = useRef(false)
  const dragging = useRef(false)
  useEffect(() => {
    if (!dirty.current && !pending.current) setVolume(savedValue)
  }, [savedValue])

  const commit = async (next: number) => {
    dragging.current = false
    if (!dirty.current || pending.current || disabled || !supported) return
    dirty.current = false
    pending.current = true
    setBusy(true)
    setMessage('Saving…')
    setError(false)
    try {
      setMessage(await save(next))
    } catch (failure) {
      setError(true)
      setMessage(failure instanceof Error ? failure.message : String(failure))
      setVolume(savedValue)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <section className="grid gap-2 px-1" aria-labelledby="sound-volume-label">
    <div className="flex items-center justify-between gap-3">
      <label id="sound-volume-label" htmlFor="sound-volume" className="text-[0.95rem] font-medium">Volume</label>
      <output htmlFor="sound-volume" className="text-sm tabular-nums text-zinc-400">{volume}%</output>
    </div>
    <input id="sound-volume" type="range" min={10} max={100} step={1} value={volume}
      aria-valuetext={`${volume}%`} aria-describedby="sound-volume-help"
      className="h-8 w-full accent-blue-400 disabled:opacity-40"
      disabled={disabled || !supported} aria-busy={busy}
      onPointerDown={(event) => {
        if (pending.current) { event.preventDefault(); return }
        dragging.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onChange={(event) => {
        if (pending.current) { event.currentTarget.value = String(volume); return }
        dirty.current = true
        const next = Number(event.currentTarget.value)
        setVolume(next)
      }}
      onPointerUp={(event) => void commit(Number(event.currentTarget.value))}
      onPointerCancel={() => { dragging.current = false; dirty.current = false; setVolume(savedValue) }}
      onKeyDown={(event) => { if (pending.current) event.preventDefault() }}
      onKeyUp={(event) => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) void commit(Number(event.currentTarget.value))
      }}
      onBlur={(event) => { if (!dragging.current) void commit(Number(event.currentTarget.value)) }} />
    <p id="sound-volume-help" className="text-xs text-zinc-500">
      {supported ? 'Chimes and speech. Release to save and hear a preview with ignition off.' : 'Update openpilot to adjust volume here.'}
    </p>
    {message ? <p role="status" className={`text-xs ${error ? 'text-red-400' : 'text-zinc-400'}`}>{message}</p> : null}
  </section>
}
