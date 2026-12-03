import { useEffect, useId, useRef } from 'react'

// The device's startup comet: blue across LEDs 1-8 and back every 4.4 s, Gaussian width
// 0.82 LED, trails at 0.14 s and 0.28 s. Same math as vamos/tools/build/generate_boot_led_pattern.py.
const PERIOD = 4.4
export function cometLevels(elapsed: number): number[] {
  const phase = elapsed % PERIOD
  const positions = [0, 0.14, 0.28].map((delay) => 3.5 - 3.5 * Math.cos((2 * Math.PI * (phase - delay)) / PERIOD))
  const weights = [1, 0.35, 0.12]
  const values = Array.from({ length: 8 }, (_, index) => weights.reduce((sum, weight, trail) => sum + weight * Math.exp(-0.5 * ((index - positions[trail]) / 0.82) ** 2), 0))
  const scale = Math.max(1, ...values)
  return values.map((value) => value / scale)
}

// LED windows in the 1150x760 product image, measured along each window's long axis.
const WINDOWS = [
  { from: [195.5, 598.5], to: [363, 611], box: [180, 560, 200, 90], leds: [0, 1, 2, 3] },
  { from: [644.1, 646.5], to: [778.7, 654.1], box: [630, 610, 165, 80], leds: [4, 5, 6, 7] },
] as const
// One stop per LED center, plus the window ends.
const STOPS = [0, 0.125, 0.375, 0.625, 0.875, 1]
const ledFor = (stop: number) => Math.min(3, Math.max(0, Math.floor(stop * 4)))
// Saturated blue on a white diffuser. Low levels are lifted so the trail still reads as blue.
const BLUE = 'rgb(8 72 255)'
const opacity = (level: number) => Math.min(1, level * 1.5) ** 0.5
// The frosted window spreads each LED into its neighbors, so the lit area looks wider than one LED.
const diffuse = (levels: number[]) => {
  const spread = levels.map((level, index) => level + 0.55 * ((levels[index - 1] ?? 0) + (levels[index + 1] ?? 0)))
  const peak = Math.max(1e-6, ...spread)
  return spread.map((level) => level / peak)
}

/** The Asius v0 product image with its LEDs running the startup comet. */
export function LedCometProduct({ className = '' }: { className?: string }) {
  const id = useId().replaceAll(':', '')
  const stops = useRef<SVGStopElement[]>([])
  useEffect(() => {
    const paint = (elapsed: number) => {
      const levels = diffuse(cometLevels(elapsed))
      WINDOWS.forEach((window, index) => {
        STOPS.forEach((stop, position) => {
          const element = stops.current[index * STOPS.length + position]
          const level = levels[window.leds[ledFor(stop)]]
          element?.setAttribute('stop-opacity', String(opacity(level)))
        })
      })
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      paint(1.1)
      return
    }
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      paint((now - start) / 1000)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])
  const windows = WINDOWS.map((window, index) => <rect key={index} x={window.box[0]} y={window.box[1]} width={window.box[2]} height={window.box[3]} fill={`url(#${id}-led${index})`} />)
  return (
    <svg className={className} viewBox="0 0 1150 760" aria-hidden="true">
      <defs>
        <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width="1150" height="760">
          <image href="/asius-v0-leds.png?v=f32c5ed143da9e0a" width="1150" height="760" />
        </mask>
        {WINDOWS.map((window, index) => (
          <linearGradient key={index} id={`${id}-led${index}`} gradientUnits="userSpaceOnUse" x1={window.from[0]} y1={window.from[1]} x2={window.to[0]} y2={window.to[1]}>
            {STOPS.map((stop, position) => (
              <stop
                key={stop}
                offset={stop}
                stopColor={BLUE}
                stopOpacity="0"
                ref={(element) => {
                  if (element) stops.current[index * STOPS.length + position] = element
                }}
              />
            ))}
          </linearGradient>
        ))}
      </defs>
      <image href="/asius-v0-off.webp?v=bb5a76cda04e3946" width="1150" height="760" />
      <g mask={`url(#${id}-mask)`}>{windows}</g>
    </svg>
  )
}
