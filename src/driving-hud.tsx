import { useRef } from 'react'
import { ArrowLeft, ArrowLeftRight, ArrowRight, Camera, Info, Map as MapIcon, OctagonAlert, TriangleAlert } from 'lucide-react'
import type { DeviceNotice } from './device-status.ts'
import { DriverMonitoringIcon } from './driver-monitoring.tsx'
import type { InCarState } from './in-car-stream.ts'
import { Button } from './ui.tsx'
import './driving-hud.css'

// Driving displays shared by Home and recorded drives.

export type DrivingTone = 'engaged' | 'warning' | 'error'

/** The openpilot border: green while engaged, orange or red for driving alerts. */
export const drivingBorder = (tone?: DrivingTone) => (tone ? `drive-border is-${tone}` : 'drive-border')

/** Speed with round signs beside it. Recordings show the cruise set speed in the sign; Home shows the road speed limit. */
export function SpeedReadout({ speed, unit, limit, cruise }: { speed?: number; unit: string; limit?: number; cruise?: number }) {
  return (
    <div className="home-speed" aria-label={speed === undefined ? 'Speed unavailable' : `Speed: ${speed} ${unit}`}>
      <strong>{speed ?? '–'}</strong>
      {cruise !== undefined ? (
        <span className="home-road-speed-limit" aria-label={`Cruise set speed: ${cruise} ${unit}`} title={`Cruise set speed: ${cruise} ${unit}`}>
          {cruise}
        </span>
      ) : null}
      {limit !== undefined ? (
        <span className="home-road-speed-limit" aria-label={`Road speed limit: ${limit} ${unit}`} title={`Road speed limit: ${limit} ${unit}`}>
          {limit}
        </span>
      ) : null}
    </div>
  )
}

/** Camera name with one dot per camera. Tap to show the next camera. */
export function CameraPill({ cameras, current, onCycle }: { cameras: readonly string[]; current: number; onCycle: () => void }) {
  return (
    <Button className="home-camera-pill" aria-label={`Camera: ${cameras[current]}. Show the next camera`} title="Show the next camera" onClick={onCycle}>
      <span aria-hidden="true">
        {cameras.map((name, index) => (
          <i key={name} className={index === current ? 'is-current' : ''} />
        ))}
      </span>
      {cameras[current]}
    </Button>
  )
}

export function DriverToggle({ state, active, label, className, onClick }: { state: InCarState['services']['driverMonitoringState']; active: boolean; label: string; className?: string; onClick: () => void }) {
  return (
    <Button className={`home-driver-toggle ${active ? 'is-active' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <DriverMonitoringIcon state={state} className={className} showEmpty />
    </Button>
  )
}

export function ViewSwitch({ view, label, onMap, onCamera }: { view: 'map' | 'camera'; label: string; onMap: () => void; onCamera: () => void }) {
  const drag = useRef<{ id: number; x: number; y: number } | undefined>(undefined)
  const swallowClick = useRef(false)
  return (
    <div
      className="home-view-switch"
      role="group"
      aria-label={label}
      onPointerDownCapture={(event) => {
        swallowClick.current = false
        if (!event.isPrimary || event.button !== 0) return
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }}
      onPointerCancelCapture={() => {
        drag.current = undefined
      }}
      onPointerUpCapture={(event) => {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        drag.current = undefined
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        if (Math.abs(dx) >= 16 && Math.abs(dx) > Math.abs(dy)) {
          swallowClick.current = true
          if (dx > 0 && view === 'map') onCamera()
          else if (dx < 0 && view === 'camera') onMap()
        }
      }}
      onClickCapture={(event) => {
        if (!swallowClick.current) return
        swallowClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <Button className="icon-frame" aria-label="Map" aria-pressed={view === 'map'} title="Map" onClick={onMap}>
        <MapIcon size={18} />
      </Button>
      <Button className="icon-frame" aria-label="Camera" aria-pressed={view === 'camera'} title="Camera" onClick={onCamera}>
        <Camera size={18} />
      </Button>
    </div>
  )
}

export function DrivingAlert({ notice }: { notice?: DeviceNotice }) {
  if (!notice) return null
  const Icon = notice.maneuver === 'left' ? ArrowLeft : notice.maneuver === 'right' ? ArrowRight : notice.maneuver === 'changing' ? ArrowLeftRight : notice.tone === 'error' ? OctagonAlert : notice.tone === 'info' ? Info : TriangleAlert
  return (
    <div className={`home-driving-alert alert-${notice.tone}`} role="alert">
      <Icon size={28} strokeWidth={2.4} aria-hidden="true" />
      <span>
        <strong>{notice.detail && notice.id === 'driving-alert' ? notice.detail.split(': ')[0] : notice.label}</strong>
        {notice.id === 'driving-alert' ? notice.detail.split(': ')[1] ? <small>{notice.detail.split(': ')[1]}</small> : null : notice.detail ? <small>{notice.detail}</small> : null}
      </span>
    </div>
  )
}
