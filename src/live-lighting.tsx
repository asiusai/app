import { Settings, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { AppClient } from './app-client.ts'
import { OPENPILOT_METHODS } from './openpilot-methods.ts'
import { automaticLighting, LiveLighting } from './live-lighting.ts'
import { Button } from './ui.tsx'

export function LiveLightingSettings({ client, device, ignition, container }: { client: AppClient; device: string; ignition?: boolean | null; container: RefObject<HTMLDivElement | null> }) {
  const [open, setOpen] = useState(false)
  const [capabilities, setCapabilities] = useState<{ leds: boolean; ir: boolean; maxLedBrightness: number; maxIrMa: number }>()
  const [canEdit, setCanEdit] = useState(false)
  const [ledManual, setLedManual] = useState(false)
  const [irManual, setIrManual] = useState(false)
  const [color, setColor] = useState('#0000ff')
  const [brightness, setBrightness] = useState(6)
  const [irMa, setIrMa] = useState(0)
  const [error, setError] = useState('')
  const controller = useRef<LiveLighting>(undefined)
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let current = true
    void client
      .callMethod(device, 'getLiveLighting')
      .then((value) => {
        if (!current) return
        const state = OPENPILOT_METHODS.getLiveLighting.result.parse(value)
        setCapabilities(state.capabilities)
        setCanEdit(state.canEdit && ignition !== true)
      })
      .catch(() => {
        if (current) setCanEdit(false)
      })
    return () => {
      current = false
    }
  }, [client, device, ignition])

  useEffect(() => {
    const control = new LiveLighting(client, device, (message) => {
      setError(message)
      setLedManual(false)
      setIrManual(false)
    })
    controller.current = control
    const pause = () => {
      if (!document.hidden) return
      control.set(automaticLighting)
      setLedManual(false)
      setIrManual(false)
    }
    document.addEventListener('visibilitychange', pause)
    return () => {
      document.removeEventListener('visibilitychange', pause)
      control.close()
    }
  }, [client, device])

  useEffect(() => {
    if (!canEdit) {
      setLedManual(false)
      setIrManual(false)
    }
  }, [canEdit])

  useEffect(() => {
    controller.current?.set({ led: canEdit && ledManual ? { color, brightness } : null, irMa: canEdit && irManual ? irMa : null })
  }, [canEdit, ledManual, irManual, color, brightness, irMa])

  useEffect(() => {
    if (!open) return
    panel.current?.showPopover()
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && !panel.current?.contains(event.target) && !event.target.closest('.live-settings-toggle')) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  if (!capabilities || (!capabilities.leds && !capabilities.ir)) return null
  return (
    <>
      <Button className="live-settings-toggle" title="Light settings" aria-label="Light settings" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Settings size={20} />
      </Button>
      {open &&
        container.current &&
        createPortal(
          <div
            ref={panel}
            className="live-lighting-panel"
            popover="manual"
            role="dialog"
            aria-label="Light settings"
            onPointerUp={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setOpen(false)
              }
            }}
          >
            <header>
              <strong>Lights</strong>
              <Button aria-label="Close light settings" onClick={() => setOpen(false)}>
                <X size={18} />
              </Button>
            </header>
            {!canEdit && <p>Turn ignition off to adjust the lights.</p>}
            {capabilities.leds && (
              <fieldset disabled={!canEdit}>
                <label className="live-lighting-mode">
                  <strong>LEDs</strong>
                  <span>
                    <input
                      type="checkbox"
                      checked={ledManual}
                      onChange={(event) => {
                        setError('')
                        setLedManual(event.target.checked)
                      }}
                    />{' '}
                    Manual
                  </span>
                </label>
                <label className="live-lighting-color">
                  Color
                  <input type="color" aria-label="LED color" value={color} disabled={!ledManual} onChange={(event) => setColor(event.target.value)} />
                </label>
                <label>
                  Brightness <output>{brightness}/255</output>
                  <input type="range" aria-label="LED brightness" min={0} max={capabilities.maxLedBrightness} step={1} value={brightness} disabled={!ledManual} onChange={(event) => setBrightness(Number(event.target.value))} />
                </label>
              </fieldset>
            )}
            {capabilities.ir && (
              <fieldset disabled={!canEdit}>
                <label className="live-lighting-mode">
                  <strong>IR</strong>
                  <span>
                    <input
                      type="checkbox"
                      checked={irManual}
                      onChange={(event) => {
                        setError('')
                        setIrManual(event.target.checked)
                      }}
                    />{' '}
                    Manual
                  </span>
                </label>
                <label>
                  Brightness <output>{irMa} mA</output>
                  <input type="range" aria-label="IR brightness" min={0} max={capabilities.maxIrMa} step={1} value={irMa} disabled={!irManual} onChange={(event) => setIrMa(Number(event.target.value))} />
                </label>
              </fieldset>
            )}
            {error && <p role="alert">{error}</p>}
            <p>Closing Live restores automatic lighting. Alerts keep priority.</p>
          </div>,
          container.current,
        )}
    </>
  )
}
