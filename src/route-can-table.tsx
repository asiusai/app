import { memo, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { RouteCanMessage } from './route-can-data.ts'
import { canAddress, canFrequency, canSampleIndex } from './route-can-data.ts'
import type { RouteDbc } from './route-dbc.ts'
import { CanByteTimeline, type CanByte } from './route-can-bytes.ts'

const columns = ['Name', 'Bus', 'ID', 'Freq', 'Bytes'] as const
type Column = (typeof columns)[number]
export type CanFilters = Record<Column, string>
const contains = (text: string, filter: string) => text.toLowerCase().includes(filter.trim().toLowerCase())
function range(filter: string, value: number, base = 10) {
  const parts = filter.trim().split('-')
  const valid = base === 16 ? /^(?:0x)?[0-9a-f]+$/i : /^\d+$/
  if (parts.length > 2 || parts.some((part) => part && !valid.test(part))) return false
  const min = parts[0] ? parseInt(parts[0], base) : 0
  const max = parts.length === 1 ? min : parts[1] ? parseInt(parts[1], base) : Infinity
  return value >= min && value <= max
}
export function filterCanMessage(message: RouteCanMessage, dbc: RouteDbc | undefined, filters: CanFilters, hex = '', frequency = 0) {
  const definition = dbc?.messages.get(message.address)
  return (
    (!filters.Name || contains(definition?.name ?? '-', filters.Name) || definition?.signals.some((signal) => contains(signal.name, filters.Name))) &&
    (!filters.Bus || range(filters.Bus, message.bus)) &&
    (!filters.ID || contains(canAddress(message.address), filters.ID) || range(filters.ID, message.address, 16)) &&
    (!filters.Freq || range(filters.Freq, Math.round(frequency))) &&
    (!filters.Bytes || contains(hex, filters.Bytes.replace(/\s/g, '')))
  )
}

const ByteCells = memo(function ByteCells({ cells }: { cells: CanByte[] }) {
  return (
    <span className="route-can-live-bytes">
      {cells.map((cell, index) => (
        <span key={index} className={cell.active ? 'active' : undefined} style={{ '--byte-fill': cell.dark, '--byte-fill-light': cell.light } as CSSProperties}>
          {cell.hex}
        </span>
      ))}
    </span>
  )
})

export function compareCanMessages(a: RouteCanMessage, b: RouteCanMessage, dbc: RouteDbc | undefined, column: Exclude<Column, 'Bytes'>, descending: boolean, time = 0) {
  const left = dbc?.messages.get(a.address)?.name,
    right = dbc?.messages.get(b.address)?.name
  if (column === 'Name' && !!left !== !!right) return left ? -1 : 1
  const result = column === 'Bus' ? a.bus - b.bus : column === 'ID' ? a.address - b.address : column === 'Freq' ? canFrequency(a.samples, time) - canFrequency(b.samples, time) : (left ?? '').localeCompare(right ?? '')
  return (result || a.address - b.address || a.bus - b.bus) * (descending ? -1 : 1)
}

export const RouteCanTable = memo(function RouteCanTable({ messages, dbc, selected, onSelect, time, ready, catalogVersion }: { messages: RouteCanMessage[]; dbc?: RouteDbc; selected: string; onSelect: (key: string) => void; time: number; ready: boolean; catalogVersion?: number }) {
  const [filters, setFilters] = useState<CanFilters>({ Name: '', Bus: '', ID: '', Freq: '', Bytes: '' })
  // Narrow screens show one search field instead of the five column filters.
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ column: Exclude<Column, 'Bytes'>; descending: boolean }>({ column: 'Name', descending: false })
  const timelines = useRef(new Map<string, CanByteTimeline>()).current
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const timeline = (message: RouteCanMessage) => {
    let value = timelines.get(message.key)
    if (!value) {
      if (timelines.size > 4096) timelines.clear()
      value = new CanByteTimeline(message.samples, message.pruned ?? 0)
      timelines.set(message.key, value)
    } else {
      value.sync(message.samples, message.pruned ?? 0)
    }
    return value
  }
  const { Bytes, Freq, ...staticFilters } = filters
  const { Name, Bus, ID } = staticFilters
  const membership = catalogVersion ?? messages
  const rows = useMemo(() => {
    const source = typeof membership === 'number' ? messagesRef.current : membership
    const matched = source.filter((message) => filterCanMessage(message, dbc, { Name, Bus, ID, Freq: '', Bytes: '' }))
    return sort.column === 'Freq' ? matched : matched.sort((a, b) => compareCanMessages(a, b, dbc, sort.column, sort.descending))
  }, [membership, dbc, Name, Bus, ID, sort.column, sort.descending])
  const filtered =
    Bytes || Freq
      ? rows.filter((message) => filterCanMessage(message, dbc, { Name: '', Bus: '', ID: '', Freq, Bytes }, ready ? (message.samples[canSampleIndex(message.samples, time)]?.hex ?? '') : '', ready ? canFrequency(message.samples, time) : 0))
      : rows
  const search = query.trim().toLowerCase()
  const matching = search
    ? filtered.filter((message) => {
        const definition = dbc?.messages.get(message.address)
        const hex = ready ? (message.samples[canSampleIndex(message.samples, time)]?.hex ?? '') : ''
        return contains(definition?.name ?? '', search) || !!definition?.signals.some((signal) => contains(signal.name, search)) || contains(canAddress(message.address), search) || contains(hex, search.replace(/\s/g, '')) || String(message.bus) === search
      })
    : filtered
  const visible = useMemo(() => {
    if (sort.column !== 'Freq') return matching
    const freqTime = ready ? time : -Infinity
    const freqs = new Map<string, number>()
    for (const message of matching) freqs.set(message.key, canFrequency(message.samples, freqTime))
    return [...matching].sort((a, b) => {
      const diff = (freqs.get(a.key)! - freqs.get(b.key)!) || a.address - b.address || a.bus - b.bus
      return diff * (sort.descending ? -1 : 1)
    })
  }, [matching, sort.column, sort.descending, ready, time])
  return (
    <table className="route-can-table" aria-label="CAN messages">
      <colgroup>
        <col className="route-can-name-col" />
        <col className="route-can-bus-col" />
        <col className="route-can-id-col" />
        <col className="route-can-freq-col" />
        <col className="route-can-bytes-col" />
      </colgroup>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col" aria-sort={sort.column === column ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
              {column === 'Bytes' ? (
                <span className="route-can-column-label">Bytes</span>
              ) : (
                <button onClick={() => setSort({ column, descending: sort.column === column ? !sort.descending : false })}>
                  {column}
                  {sort.column === column ? <span aria-hidden="true">{sort.descending ? '▴' : '▾'}</span> : null}
                </button>
              )}
            </th>
          ))}
        </tr>
        <tr className="route-can-search-row">
          <td colSpan={5}>
            <input aria-label="Filter messages" placeholder="Filter by name, ID, or bytes" value={query} onChange={(event) => setQuery(event.target.value)} />
          </td>
        </tr>
        <tr className="route-can-filter-row">
          {columns.map((column) => (
            <td key={column}>
              <input
                aria-label={`Filter ${column}`}
                placeholder={column === 'Freq' ? 'Hz' : column === 'Bus' || column === 'ID' ? column : `Filter ${column}`}
                value={filters[column]}
                onChange={(event) => setFilters({ ...filters, [column]: event.target.value })}
              />
            </td>
          ))}
        </tr>
      </thead>
      <tbody>
        {visible.map((message) => {
          const definition = dbc?.messages.get(message.address)
          return (
            <tr
              className="route-can-message"
              key={message.key}
              aria-selected={message.key === selected}
              tabIndex={0}
              onClick={() => onSelect(message.key)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelect(message.key)
                }
              }}
            >
              <td title={definition?.name}>
                <span className="route-can-name">{definition?.name ?? '-'}</span>
                <small className="route-can-name-id">{canAddress(message.address)}</small>
              </td>
              <td>{message.bus}</td>
              <td>{canAddress(message.address)}</td>
              <td title="Messages per second">{ready && canSampleIndex(message.samples, time) >= 0 ? Math.round(canFrequency(message.samples, time)) : '-'}</td>
              <td className="route-can-bytes-cell">
                <ByteCells cells={timeline(message).at(ready ? time : -Infinity)} />
              </td>
            </tr>
          )
        })}
        {!visible.length ? (
          <tr>
            <td colSpan={5} className="route-can-no-results">
              No matching messages.
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  )
})
