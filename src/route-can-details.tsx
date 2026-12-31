import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronRight } from 'lucide-react'
import { canBytes, canSampleIndex, type RouteCanMessage } from './route-can-data.ts'
import { decodeSignals, type DbcMessage } from './route-dbc.ts'
import { CanSignalTimeline } from './route-can-signals.ts'
import { activityFill, byteFill, CanActivityTracker, cssColor, signalBits, signalColor, signalFill, signalHighlight, signalOutline } from './route-can-style.ts'

const BITS_MSB_FIRST = [7, 6, 5, 4, 3, 2, 1, 0] as const
const timestamp = (time: number) => `${Math.floor(Math.max(0, time) / 60)}:${(Math.max(0, time) % 60).toFixed(3).padStart(6, '0')}`
const signalStyles = (color: [number, number, number], intensity = 25) =>
  ({
    '--signal-color': cssColor(color),
    '--signal-fill': signalFill(color, Math.max(25, intensity), true),
    '--signal-fill-light': signalFill(color, Math.max(25, intensity), false),
    '--signal-highlight': signalHighlight(color),
    '--signal-edge': signalOutline(color, true),
    '--signal-edge-light': signalOutline(color, false),
  }) as CSSProperties

export function RouteCanDetails({ message, definition, time, ready, view, onSeek }: { message: RouteCanMessage; definition?: DbcMessage; time: number; ready: boolean; view: 'messages' | 'logs'; onSeek: (time: number) => void }) {
  const [filter, setFilter] = useState('')
  const [hover, setHover] = useState('')
  const signalTimelineRef = useRef<CanSignalTimeline | undefined>(undefined)
  const activityTrackerRef = useRef<CanActivityTracker | undefined>(undefined)
  const cursor = ready ? canSampleIndex(message.samples, time) : -1
  const sample = message.samples[cursor]
  const bytes = canBytes(sample?.hex ?? '')
  const fields = useMemo(() => {
    const type = (mux: number | 'M' | undefined) => (mux === 'M' ? 2 : mux === undefined ? 0 : 1)
    return (definition?.signals ?? [])
      .map((signal) => {
        const bits = signalBits(signal)
        return { signal, color: signalColor(signal), bits, bitSet: new Set(bits) }
      })
      .sort(({ signal: a }, { signal: b }) => type(b.mux) - type(a.mux) || (typeof a.mux === 'number' && typeof b.mux === 'number' ? a.mux - b.mux : 0) || a.start - b.start || a.name.localeCompare(b.name))
  }, [definition])
  const hasMuxedSignals = useMemo(() => fields.some(({ signal }) => signal.mux !== undefined && signal.mux !== 'M'), [fields])
  const activeMuxKey = useMemo(() => {
    if (!hasMuxedSignals || !definition || !sample) return ''
    return decodeSignals(definition, sample.hex)
      .map((signal) => signal.name)
      .join('\0')
  }, [hasMuxedSignals, definition, sample])
  const active = useMemo(() => {
    if (!hasMuxedSignals) return fields
    const current = new Set(activeMuxKey ? activeMuxKey.split('\0') : [])
    return fields.filter(({ signal }) => signal.mux === undefined || signal.mux === 'M' || current.has(signal.name))
  }, [fields, hasMuxedSignals, activeMuxKey])
  const history = useMemo(() => {
    if (!definition) {
      signalTimelineRef.current = undefined
      return undefined
    }
    if (!signalTimelineRef.current) signalTimelineRef.current = new CanSignalTimeline(message.samples, definition, message.pruned ?? 0)
    else signalTimelineRef.current.sync(message.samples, definition, message.pruned ?? 0)
    return signalTimelineRef.current
  }, [message.samples, message.pruned, definition])
  const values = history?.at(ready ? time : -Infinity)
  const size = sample ? bytes.length : (definition?.size ?? 8)
  // Live samples append between UI updates; replay samples remain immutable.
  const sampleCount = message.samples.length
  const activity = useMemo(() => {
    activityTrackerRef.current ??= new CanActivityTracker()
    return activityTrackerRef.current.update(message.samples, size, message.pruned ?? 0, sampleCount)
  }, [message.samples, message.pruned, sampleCount, size])
  const bitRows = useMemo(
    () =>
      Array.from({ length: size }, (_, row) =>
        BITS_MSB_FIRST.map((bit) => {
          const position = row * 8 + bit
          // Native Cabana draws shorter overlapping definitions last.
          const owners = active.filter((field) => field.bitSet.has(position)).sort((a, b) => b.signal.size - a.signal.size)
          const field = owners.at(-1)
          const edge = (neighbor: number) => Boolean(field && !field.bitSet.has(neighbor))
          const style = field
            ? signalStyles(field.color, activity.bits[position])
            : ({ '--signal-fill': activityFill(activity.bits[position] ?? 0, true), '--signal-fill-light': activityFill(activity.bits[position] ?? 0, false) } as CSSProperties)
          const marker = field && (field.bits[0] === position || field.bits.at(-1) === position) ? ((field.signal.little ? field.bits.at(-1) : field.bits[0]) === position ? 'M' : 'L') : undefined
          return {
            bit,
            fieldName: field?.signal.name,
            ownerNames: new Set(owners.map(({ signal }) => signal.name)),
            overlap: owners.length > 1,
            style,
            label: `${row}:${bit}${field ? ` ${field.signal.name}` : ''}`,
            left: bit === 7 || edge(position + 1),
            right: bit === 0 || edge(position - 1),
            top: edge(position - 8),
            bottom: edge(position + 8),
            marker,
          }
        }),
      ),
    [active, activity, size],
  )
  const matching = fields.filter(({ signal }) => signal.name.toLowerCase().includes(filter.toLowerCase()))
  return (
    <>
      {view === 'messages' ? (
        <div role="region" aria-label="Messages" className="route-can-detail-body">
          {sample && !sample.valid ? <p className="route-error">This frame was marked invalid by the device.</p> : null}
          <div className="route-can-bits" aria-label="Payload bits, most significant bit first">
            {bitRows.map((cells, row) => {
              const byteValue = sample ? parseInt(bytes[row]!, 16) : 0
              return (
                <div className="route-can-bit-row" key={row}>
                  <span className="route-can-byte-index">{row}</span>
                  {cells.map((cell) => (
                    <span
                      key={cell.bit}
                      className={`route-can-bit${cell.fieldName ? ' defined' : ''}${hover && cell.ownerNames.has(hover) ? ' highlighted' : ''}${cell.overlap ? ' overlap' : ''}`}
                      style={cell.style}
                      title={cell.label}
                      data-signal={cell.fieldName}
                      data-left={cell.left}
                      data-right={cell.right}
                      data-top={cell.top}
                      data-bottom={cell.bottom}
                      onPointerEnter={() => setHover(cell.fieldName ?? '')}
                      onPointerLeave={() => setHover('')}
                    >
                      {sample ? (byteValue >> cell.bit) & 1 : '-'}
                      {cell.marker ? <small>{cell.marker}</small> : null}
                    </span>
                  ))}
                  <strong className="route-can-byte-hex" style={{ '--byte-fill': byteFill(activity.bytes[row] ?? 0, true), '--byte-fill-light': byteFill(activity.bytes[row] ?? 0, false) } as CSSProperties}>
                    {bytes[row] ?? '-'}
                  </strong>
                </div>
              )
            })}
          </div>
          <div className="route-can-signals">
            <div className="route-can-signal-toolbar">
              <span>Signals: {fields.length}</span>
              <input aria-label="Filter Signal" placeholder="Filter Signal" value={filter} onChange={(event) => setFilter(event.target.value)} />
            </div>
            {definition?.unsupported ? <p className="route-can-empty">This message uses an unsupported DBC encoding. Raw bytes remain available.</p> : null}
            <div className="route-can-signal-scroll">
              {matching.map((field) => {
                const { signal } = field,
                  value = values?.get(signal.name)
                return (
                  <details key={signal.name} className={`route-can-signal${hover === signal.name ? ' highlighted' : ''}`} style={signalStyles(field.color)} onPointerEnter={() => setHover(signal.name)} onPointerLeave={() => setHover('')}>
                    <summary>
                      <ChevronRight size={12} />
                      <span className="route-can-swatch" />
                      <span className="route-can-signal-name" title={signal.name}>
                        {signal.name}
                      </span>
                      <span className="route-can-signal-value" title={value ? `Last received at ${timestamp(value.time)}` : 'Not received at this playback time'}>
                        {value?.value ?? '-'} <small>{value?.unit}</small>
                      </span>
                    </summary>
                    <dl>
                      {Object.entries({
                        'Start bit': signal.start,
                        Size: `${signal.size} bits`,
                        'Byte order': signal.little ? 'Little endian' : 'Big endian',
                        Signed: signal.signed ? 'Yes' : 'No',
                        Factor: signal.factor,
                        Offset: signal.offset,
                      }).map(([name, value]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )
              })}
            </div>
            {!definition ? <p className="route-can-empty">No DBC definition for this message.</p> : null}
          </div>
        </div>
      ) : (
        <div role="region" aria-label="Logs" className="route-can-history route-can-detail-body">
          <div className="route-can-history-scroll">
            {message.samples
              .slice(Math.max(0, cursor - 49), Math.max(0, cursor + 1))
              .reverse()
              .map((frame, index) => (
                <button key={`${frame.time}:${index}`} onClick={() => onSeek(frame.time)}>
                  <time>{timestamp(frame.time)}</time>
                  <code>{canBytes(frame.hex).join(' ')}</code>
                </button>
              ))}
            {cursor < 0 && ready ? (
              <button onClick={() => onSeek(message.samples[0]!.time)}>
                Go to first frame <ChevronRight size={16} />
              </button>
            ) : null}
          </div>
        </div>
      )}
    </>
  )
}
