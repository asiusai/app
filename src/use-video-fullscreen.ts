import { useCallback, useEffect, useRef, useState, type RefObject, type PointerEvent, type MouseEvent } from 'react'
import { videoOrientation } from './video-orientation.ts'
import './video-fullscreen.css'

// Keep the existing canvas and stream mounted through fullscreen transitions.
// A vertical swipe in fullscreen exits, or with `onVerticalSwipe` steps through views (up = next).
export function useVideoFullscreen(view: RefObject<HTMLDivElement | null>, onVerticalSwipe?: (step: 1 | -1) => void) {
  const [fullscreen, setFullscreen] = useState(false)
  const active = useRef(false)
  const entering = useRef(false)
  const transition = useRef(0)
  const lastTap = useRef<{ time: number; x: number; y: number } | undefined>(undefined)
  const lastPointerType = useRef('mouse')
  const swipe = useRef<{ id: number; x: number; y: number; rotated: boolean; moved: boolean } | undefined>(undefined)
  const suppressClick = useRef(false)
  const exit = useCallback(() => {
    if (active.current) void videoOrientation.set(false)
    transition.current++
    entering.current = false
    active.current = false
    swipe.current = undefined
    lastTap.current = undefined
    setFullscreen(false)
    const element = view.current
    if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {})
    if (element?.hasAttribute('popover')) {
      element.hidePopover()
      element.removeAttribute('popover')
    }
  }, [view])
  const toggle = useCallback(() => {
    if (active.current) return exit()
    const element = view.current
    if (!element) return
    const request = ++transition.current
    entering.current = true
    active.current = true
    setFullscreen(true)
    // iPhone and some embedded browsers cannot fullscreen a canvas container.
    // The popover top layer fills the app viewport without reparenting the stream.
    const overlay = () => {
      if (transition.current !== request || !active.current || view.current !== element) return
      entering.current = false
      if (typeof element.showPopover !== 'function') return exit()
      element.setAttribute('popover', 'manual')
      element.showPopover()
      void videoOrientation.set(true)
      requestAnimationFrame(() => {
        if (transition.current !== request || !active.current || !element.matches(':popover-open')) return
        // Chromium can skip nested container layout when a popover reopens after rotation.
        // Rebuild that layout without replacing the canvas or restarting the stream.
        const content = element.querySelector<HTMLElement>('.in-car-embedded')
        if (content) {
          const display = content.style.display
          content.style.display = 'none'
          void content.offsetHeight
          content.style.display = display
        }
      })
    }
    if (document.fullscreenEnabled && element.requestFullscreen)
      void element
        .requestFullscreen()
        .then(() => {
          if (transition.current === request && active.current) {
            entering.current = false
            void videoOrientation.set(true)
          }
          if (!active.current && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {})
        })
        .catch(overlay)
    else overlay()
  }, [exit, view])
  useEffect(() => {
    const orientation = matchMedia('(orientation: landscape)')
    const rotate = () => {
      lastTap.current = undefined
      swipe.current = undefined
    }
    const changed = () => {
      // An earlier exit event can arrive after the next fullscreen request starts.
      if (!entering.current && !document.fullscreenElement && active.current && !view.current?.hasAttribute('popover')) exit()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && active.current) {
        event.preventDefault()
        exit()
      }
    }
    orientation.addEventListener('change', rotate)
    document.addEventListener('fullscreenchange', changed)
    document.addEventListener('keydown', onEscape)
    const element = view.current
    return () => {
      if (active.current) void videoOrientation.set(false)
      transition.current++
      entering.current = false
      active.current = false
      orientation.removeEventListener('change', rotate)
      document.removeEventListener('fullscreenchange', changed)
      document.removeEventListener('keydown', onEscape)
      if (element?.hasAttribute('popover')) {
        element.hidePopover()
        element.removeAttribute('popover')
      }
      if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {})
    }
  }, [exit, view])
  const interactive = (target: EventTarget) => (target as Element).closest('button, input, select, textarea, a, [role="slider"], [role="dialog"]')
  const onPointerDown = (event: PointerEvent) => {
    suppressClick.current = false
    swipe.current = undefined
    if (!event.isPrimary) {
      lastTap.current = undefined
      return
    }
    if (event.pointerType === 'mouse' || interactive(event.target)) return
    const content = view.current?.querySelector('.video-fullscreen-content')
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rotated: !!content && getComputedStyle(content).transform !== 'none', moved: false }
  }
  const onPointerMove = (event: PointerEvent) => {
    const start = swipe.current
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
      start.moved = true
      lastTap.current = undefined
      if (active.current) event.currentTarget.setPointerCapture(event.pointerId)
    }
  }
  const onPointerCancel = () => {
    swipe.current = undefined
    lastTap.current = undefined
  }
  const onClickCapture = (event: MouseEvent) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  const onPointerUp = (event: PointerEvent, doubleTap = true) => {
    lastPointerType.current = event.pointerType
    const start = swipe.current
    swipe.current = undefined
    if (start?.id === event.pointerId) {
      const dx = event.clientX - start.x
      const dy = event.clientY - start.y
      if (start.moved || Math.hypot(dx, dy) > 10) {
        lastTap.current = undefined
        suppressClick.current = true
        // The portrait fallback rotates the content by 90 degrees.
        const down = start.rotated ? -dx : dy
        const across = start.rotated ? dy : dx
        if (active.current && Math.abs(down) >= 64 && Math.abs(down) > Math.abs(across) * 1.25) {
          event.preventDefault()
          if (onVerticalSwipe) onVerticalSwipe(down < 0 ? 1 : -1)
          else if (down > 0) exit()
        }
        return
      }
    }
    // Double-tap toggles fullscreen in any orientation. Fullscreen always shows the video in landscape.
    if (!doubleTap || event.pointerType === 'mouse' || !event.isPrimary || interactive(event.target)) return
    const previous = lastTap.current
    const next = { time: performance.now(), x: event.clientX, y: event.clientY }
    if (previous && next.time - previous.time < 300 && Math.hypot(next.x - previous.x, next.y - previous.y) < 32) {
      lastTap.current = undefined
      toggle()
    } else lastTap.current = next
  }
  const onDoubleClick = (event: MouseEvent) => {
    if (lastPointerType.current === 'mouse' && !(event.target as Element).closest('button')) toggle()
  }
  return { fullscreen, toggle, exit, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture, onDoubleClick }
}
