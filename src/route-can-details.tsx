import { useMemo, useState, type CSSProperties } from 'react'
import { ChevronRight } from 'lucide-react'
import { canBytes, canSampleIndex, type RouteCanMessage } from './route-can-data.ts'
import { decodeSignals, type DbcMessage } from './route-dbc.ts'
import { CanSignalTimeline } from './route-can-signals.ts'
import { activityFill, byteFill, messageActivity, cssColor, signalBits, signalColor, signalFill, signalHighlight, signalOutline } from './route-can-style.ts'

const timestamp = (time: number) => `${Math.floor(Math.max(0, time) / 60)}:${(Math.max(0, time) % 60).toFixed(3).padStart(6, '0')}`
export function RouteCanDetails({ message, definition, time, ready, view, onSeek }: { message: RouteCanMessage; definition?: DbcMessage; time: number; ready: boolean; view: 'messages' | 'logs'; onSeek: (time: number) => void }) {
  const [filter, setFilter] = useState('')
  const [hover, setHover] = useState('')
  const cursor = ready ? canSampleIndex(message.samples, time) : -1
  const sample = message.samples[cursor]
  const bytes = canBytes(sample?.hex ?? '')
  const current = useMemo(() => new Set(definition && sample ? decodeSignals(definition, sample.hex).map((signal) => signal.name) : []), [definition, sample])
  const history = useMemo(() => (definition ? new CanSignalTimeline(message.samples, definition) : undefined), [message.samples, definition])
  const values = history?.at(ready ? time : -Infinity)
  const fields = useMemo(() => {
    const type = (mux: number | 'M' | undefined) => (mux === 'M' ? 2 : mux === undefined ? 0 : 1)
    return (definition?.signals ?? [])
      .map((signal) => ({ signal, color: signalColor(signal), bits: signalBits(signal) }))
      .sort(({ signal: a }, { signal: b }) => type(b.mux) - type(a.mux) || (typeof a.mux === 'number' && typeof b.mux === 'number' ? a.mux - b.mux : 0) || a.start - b.start || a.name.localeCompare(b.name))
  }, [definition])
  const size = sample ? bytes.length : (definition?.size ?? 8)
  // Live samples append between UI updates; replay samples remain immutable.
  const sampleCount = message.samples.length
  const activity = useMemo(() => messageActivity(message.samples.slice(0, sampleCount), size), [message.samples, sampleCount, size])
  const active = fields.filter(({ signal }) => signal.mux === undefined || signal.mux === 'M' || current.has(signal.name))
  const matching = fields.filter(({ signal }) => signal.name.toLowerCase().includes(filter.toLowerCase()))
  const signalStyles = (field: (typeof fields)[number], intensity = 25) =>
    ({
      '--signal-color': cssColor(field.color),
      '--signal-fill': signalFill(field.color, Math.max(25, intensity), true),
      '--signal-fill-light': signalFill(field.color, Math.max(25, intensity), false),
      '--signal-highlight': signalHighlight(field.color),
      '--signal-edge': signalOutline(field.color, true),
      '--signal-edge-light': signalOutline(field.color, false),
    }) as CSSProperties
  return (
    <>
      {view === 'messages' ? (
        <div role="region" aria-label="Messages" className="route-can-detail-body">
          {sample && !sample.valid ? <p className="route-error">This frame was marked invalid by the device.</p> : null}
          <div className="route-can-bits" aria-label="Payload bits, most significant bit first">
            {Array.from({ length: size }, (_, row) => (
              <div className="route-can-bit-row" key={row}>
                <span className="route-can-byte-index">{row}</span>
                {[7, 6, 5, 4, 3, 2, 1, 0].map((bit) => {
                  const position = row * 8 + bit
                  // Native Cabana draws shorter overlapping definitions last.
                  const owners = active.filter((field) => field.bits.includes(position)).sort((a, b) => b.signal.size - a.signal.size)
                  const field = owners.at(-1)
                  const edge = (neighbor: number) => field && !field.bits.includes(neighbor)
                  const style = field
                    ? signalStyles(field, activity.bits[position])
                    : ({ '--signal-fill': activityFill(activity.bits[position] ?? 0, true), '--signal-fill-light': activityFill(activity.bits[position] ?? 0, false) } as CSSProperties)
                  const label = `${row}:${bit}${field ? ` ${field.signal.name}` : ''}`
                  return (
                    <span
                      key={bit}
                      className={`route-can-bit${field ? ' defined' : ''}${hover && owners.some(({ signal }) => signal.name === hover) ? ' highlighted' : ''}${owners.length > 1 ? ' overlap' : ''}`}
                      style={style}
                      title={label}
                      data-signal={field?.signal.name}
                      data-left={bit === 7 || edge(position + 1)}
                      data-right={bit === 0 || edge(position - 1)}
                      data-top={edge(position - 8)}
                      data-bottom={edge(position + 8)}
                      onPointerEnter={() => setHover(field?.signal.name ?? '')}
                      onPointerLeave={() => setHover('')}
                    >
                      {sample ? (parseInt(bytes[row]!, 16) >> bit) & 1 : '-'}
                      {field && (field.bits[0] === position || field.bits.at(-1) === position) ? <small>{(field.signal.little ? field.bits.at(-1) : field.bits[0]) === position ? 'M' : 'L'}</small> : null}
                    </span>
                  )
                })}
                <strong className="route-can-byte-hex" style={{ '--byte-fill': byteFill(activity.bytes[row] ?? 0, true), '--byte-fill-light': byteFill(activity.bytes[row] ?? 0, false) } as CSSProperties}>
                  {bytes[row] ?? '-'}
                </strong>
              </div>
            ))}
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
                  <details key={signal.name} className={`route-can-signal${hover === signal.name ? ' highlighted' : ''}`} style={signalStyles(field)} onPointerEnter={() => setHover(signal.name)} onPointerLeave={() => setHover('')}>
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
