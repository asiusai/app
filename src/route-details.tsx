import { deviceModelName } from './core/device-model.ts'
import { memo, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LoaderCircle, Minus } from 'lucide-react'
import type { RouteSummary } from './storage/schema.ts'
import { routeRepository } from './route-repository.ts'
import type { RouteLogLoader } from './route-log-loader.ts'
import type { RouteClip } from './route-location.ts'
import { compactSignal, routeSignals, signalAt, type RouteInsights, type SignalDefinition, type SignalPoint } from './route-insights.ts'
import { useRouteInsights } from './route-insights-loader.ts'
import { Button } from './ui.tsx'
import './route-details.css'

const stamp = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, '0')}`
const valueText = (signal: SignalDefinition, value: number | undefined) =>
  value === undefined
    ? 'No data'
    : signal.states
      ? (signal.states[Math.round(value)] ?? 'Unknown')
      : `${Number(value.toFixed(signal.precision ?? (signal.unit === 'V' || signal.unit === 'm/s²' ? 1 : 0)))}${signal.unit ? ` ${signal.unit}` : ''}`
const tabs = ['Files', 'Route', 'Graphs', 'Info'] as const
const groups = [...new Set(routeSignals.map((signal) => signal.group))]
const rlogGroups = new Set(routeSignals.filter((signal) => signal.rlogOnly).map((signal) => signal.group))
const signalsKey = 'asius.route-graphs.signals'
function readSelectedSignals(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(signalsKey) ?? 'null')
    if (Array.isArray(saved)) return [...new Set(saved.filter((group): group is string => typeof group === 'string' && groups.includes(group)))]
  } catch {
    // Use the default selection when browser storage is unavailable.
  }
  return ['Speed']
}

export function RouteDetails({
  logs,
  useRlog,
  summary,
  summaryLoading = false,
  clip,
  time,
  duration,
  onSeek,
  routeMap,
  children,
}: {
  logs: RouteLogLoader
  useRlog: boolean
  summary?: RouteSummary
  summaryLoading?: boolean
  clip: RouteClip
  time: number
  duration: number
  onSeek: (time: number) => void
  routeMap: ReactNode
  children: ReactNode
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>('Files')
  const id = useId()
  const insights = useRouteInsights(logs, tab === 'Graphs', useRlog)
  const totalDuration = duration || Math.max(0, ...logs.segments.map((segment) => (segment + 1) * 60))
  return (
    <section className="route-details" aria-label="Drive details">
      <div className="route-detail-tabs" role="tablist" aria-label="Drive details">
        {tabs.map((name, index) => (
          <Button
            key={name}
            role="tab"
            id={`${id}-${name}`}
            aria-controls={`${id}-${name}-panel`}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => setTab(name)}
            onKeyDown={(event) => {
              const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined
              if (next === undefined) return
              event.preventDefault()
              setTab(tabs[next])
              document.getElementById(`${id}-${tabs[next]}`)?.focus()
            }}
          >
            {name}
          </Button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-Files-panel`} aria-labelledby={`${id}-Files`} hidden={tab !== 'Files'}>
        {children}
      </div>
      <div role="tabpanel" id={`${id}-Route-panel`} aria-labelledby={`${id}-Route`} hidden={tab !== 'Route'}>
        {tab === 'Route' ? routeMap : null}
      </div>
      {(['Graphs', 'Info'] as const).map((name) => (
        <div key={name} role="tabpanel" id={`${id}-${name}-panel`} aria-labelledby={`${id}-${name}`} hidden={tab !== name} className="route-detail-content">
          {name === 'Graphs' && insights.errors.length ? (
            <p className="route-error" role="alert">
              {insights.errors.length} log segments could not load. <Button onClick={insights.retry}>Retry</Button>
            </p>
          ) : null}
          {name === 'Graphs' ? (
            tab === 'Graphs' ? (
              <RouteGraphs results={insights.results} time={time} duration={totalDuration} clip={clip} onSeek={onSeek} hasRlogs={logs.hasRlogs} useRlog={useRlog} />
            ) : null
          ) : (
            <RouteInfo info={summary?.info} loading={summaryLoading} />
          )}
        </div>
      ))}
    </section>
  )
}

type GraphRow = { signal: SignalDefinition; points: SignalPoint[]; min: number; max: number; path: string; available: boolean }
const graphLeft = 40
/** The grid, axes, and traces. They change only with the data, signals, clip, or width, not with playback time. */
const GraphTraces = memo(function GraphTraces({ rows, width, height, start, end }: { rows: GraphRow[]; width: number; height: number; start: number; end: number }) {
  const plotLeft = graphLeft
  const plotRight = width - 12
  const x = (seconds: number) => plotLeft + Math.max(0, Math.min(1, (seconds - start) / (end - start))) * (plotRight - plotLeft)
  const tickCount = width < 500 ? 3 : 6
  return (
    <>
      {Array.from({ length: tickCount }, (_, i) => {
        const t = start + ((end - start) * i) / (tickCount - 1)
        return (
          <g key={i}>
            <line x1={x(t)} x2={x(t)} y1={25} y2={height - 25} className="route-graph-grid" />
            <text x={x(t)} y={height - 7} textAnchor={i === 0 ? 'start' : i === tickCount - 1 ? 'end' : 'middle'} className="route-graph-axis">
              {stamp(t)}
            </text>
          </g>
        )
      })}
      {rows.map(({ signal, min, max, path, available }, index) => (
        <g key={signal.id} transform={`translate(0,${index * 120})`}>
          <text x={plotLeft} y={18} fill={signal.color} className="route-graph-name">
            {signal.label}
          </text>
          <line x1={plotLeft} x2={plotRight} y1={103} y2={103} className="route-graph-grid" />
          {!signal.states ? (
            <>
              <text x={plotLeft - 7} y={40} textAnchor="end" className="route-graph-axis">
                {Number(max.toFixed(1))}
              </text>
              <text x={plotLeft - 7} y={103} textAnchor="end" className="route-graph-axis">
                {Number(min.toFixed(1))}
              </text>
            </>
          ) : null}
          {available ? (
            <path d={path} stroke={signal.color} fill="none" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
          ) : (
            <text x={(plotLeft + plotRight) / 2} y={70} textAnchor="middle" className="route-graph-axis">
              No recorded data
            </text>
          )}
        </g>
      ))}
    </>
  )
})

function RouteGraphs({ results, time, duration, clip, onSeek, hasRlogs, useRlog }: { results: RouteInsights[]; time: number; duration: number; clip: RouteClip; onSeek: (time: number) => void; hasRlogs: boolean; useRlog: boolean }) {
  const fullLogs = hasRlogs && useRlog
  const [selected, setSelected] = useState(readSelectedSignals)
  useEffect(() => {
    try {
      localStorage.setItem(signalsKey, JSON.stringify(selected))
    } catch {
      // Graph controls still work without browser storage.
    }
  }, [selected])
  const [hover, setHover] = useState<number>()
  const [width, setWidth] = useState(800)
  const frame = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  useEffect(() => {
    if (!frame.current) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(220, entry.contentRect.width)))
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [])
  const series = useMemo(() => Object.fromEntries(routeSignals.map((signal) => [signal.id, results.flatMap((result) => result.series[signal.id] ?? [])])), [results])
  const start = Math.max(0, clip.start ?? 0)
  const end = Math.max(start + 1, Math.min(duration, clip.end ?? duration))
  const plotLeft = graphLeft,
    plotRight = width - 12,
    plotWidth = plotRight - plotLeft
  const x = (seconds: number) => plotLeft + Math.max(0, Math.min(1, (seconds - start) / (end - start))) * plotWidth
  const rows = useMemo<GraphRow[]>(
    () =>
      routeSignals
        .filter((signal) => selected.includes(signal.group) && (!signal.rlogOnly || fullLogs))
        .map((signal) => {
          const points = series[signal.id]
          const visible = points.filter(([time]) => time >= start - 2.5 && time <= end + 2.5)
          const values = visible.flatMap(([, value]) => (value === null ? [] : [value]))
          let min = signal.range?.[0] ?? (signal.states ? 0 : values.length ? values.reduce((min, value) => Math.min(min, value), Infinity) : 0)
          let max = signal.range?.[1] ?? (signal.states ? signal.states.length - 1 : values.length ? values.reduce((max, value) => Math.max(max, value), -Infinity) : 1)
          if (max === min) {
            min -= 1
            max += 1
          }
          const broken: SignalPoint[] = []
          for (const point of visible) {
            const previous = broken.at(-1)
            if (previous && point[0] - previous[0] > 2.5) broken.push([previous[0], null])
            broken.push(point)
          }
          const scaled = compactSignal(broken, Math.max(0.001, (end - start) / plotWidth))
          let path = '',
            previous: SignalPoint | undefined
          for (const point of scaled) {
            if (point[1] === null) {
              previous = undefined
              continue
            }
            const px = plotLeft + ((point[0] - start) / (end - start)) * plotWidth
            const py = 99 - ((point[1] - min) / (max - min)) * 63
            if (point[0] < start || point[0] > end) {
              previous = point
              continue
            }
            const joined = previous && previous[1] !== null && previous[0] >= start
            path += `${joined ? (signal.states ? `H${px.toFixed(1)}V` : 'L') : 'M'}${joined && signal.states ? py.toFixed(1) : `${px.toFixed(1)},${py.toFixed(1)}`}`
            previous = point
          }
          return { signal, points, min, max, path, available: values.length > 0 }
        }),
    [series, selected, start, end, plotWidth, fullLogs, plotLeft],
  )
  const height = Math.max(1, rows.length) * 120 + 28
  const at = Math.max(start, Math.min(end, hover ?? time))
  const pointerTime = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return start + Math.max(0, Math.min(1, (((event.clientX - bounds.left) * width) / bounds.width - plotLeft) / plotWidth)) * (end - start)
  }
  return (
    <div className="route-graphs">
      <div className="route-graph-options" role="group" aria-label="Graph signals">
        {groups.map((group) => {
          const disabled = rlogGroups.has(group) && !fullLogs
          return (
            <Button
              key={group}
              disabled={disabled}
              title={disabled ? (hasRlogs ? 'Enable Use rlog in video settings.' : 'Upload an rlog to view this signal.') : undefined}
              aria-pressed={!disabled && selected.includes(group)}
              onClick={() => setSelected((previous) => (previous.includes(group) ? previous.filter((value) => value !== group) : [...previous, group]))}
            >
              {group}
            </Button>
          )
        })}
      </div>
      <div className="route-graph-toolbar">
        <span>{stamp(at)}</span>
      </div>
      <div ref={frame} className="route-graph-frame">
        {!rows.length ? (
          <p className="route-notice">Select a signal to show its graph.</p>
        ) : (
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="slider"
            aria-label="Drive graph playhead"
            aria-valuemin={start}
            aria-valuemax={end}
            aria-valuenow={Math.max(start, Math.min(end, time))}
            aria-valuetext={`Video at ${stamp(time)}`}
            tabIndex={0}
            onKeyDown={(event) => {
              const next = event.key === 'ArrowRight' ? time + (event.shiftKey ? 10 : 1) : event.key === 'ArrowLeft' ? time - (event.shiftKey ? 10 : 1) : event.key === 'Home' ? start : event.key === 'End' ? end : undefined
              if (next === undefined) return
              event.preventDefault()
              onSeek(Math.max(start, Math.min(end, next)))
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              dragging.current = true
              event.currentTarget.setPointerCapture(event.pointerId)
              onSeek(pointerTime(event))
            }}
            onPointerMove={(event) => {
              const target = pointerTime(event)
              setHover(target)
              if (dragging.current) onSeek(target)
            }}
            onPointerUp={() => {
              dragging.current = false
            }}
            onPointerCancel={() => {
              dragging.current = false
            }}
            onLostPointerCapture={() => {
              dragging.current = false
            }}
            onPointerLeave={() => {
              if (!dragging.current) setHover(undefined)
            }}
          >
            <GraphTraces rows={rows} width={width} height={height} start={start} end={end} />
            {rows.map(({ signal, points }, index) => (
              <text key={signal.id} x={plotRight} y={18 + index * 120} textAnchor="end" className="route-graph-value">
                {valueText(signal, signalAt(points, at))}
              </text>
            ))}
            {time >= start && time <= end ? (
              <g className="route-graph-playhead">
                <line x1={x(time)} x2={x(time)} y1={25} y2={height - 25} />
                <path d={`M${x(time) - 4},25h8l-4,6z`} />
              </g>
            ) : null}
            {hover !== undefined ? <line x1={x(hover)} x2={x(hover)} y1={25} y2={height - 25} className="route-graph-hover" /> : null}
          </svg>
        )}
      </div>
    </div>
  )
}

export const RouteInfo = memo(function RouteInfo({ info, loading }: { info?: RouteSummary['info']; loading: boolean }) {
  const repository = routeRepository(info)
  const fields: [string, string | undefined, string?][] = [
    ['Car', info?.carFingerprint],
    ['Brand', info?.carBrand],
    ['openpilot version', info?.openpilotVersion],
    ['Device', deviceModelName(info?.deviceType)],
    ['Fork', repository?.name, repository?.url],
    ['Branch', info?.gitBranch, repository?.branch],
    ['Commit', (info?.gitSrcCommit || info?.gitCommit)?.slice(0, 12), repository?.commit],
  ]
  return (
    <dl className="route-metadata" aria-busy={loading}>
      {fields.map(([name, value, href]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            {value ? (
              href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {value}
                </a>
              ) : (
                value
              )
            ) : (
              <span role="img" aria-label={loading ? 'Loading' : 'Not recorded'} title={loading ? 'Loading' : 'Not recorded'}>
                {loading ? <LoaderCircle size={16} className="animate-spin" /> : <Minus size={16} />}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
})
