import { useState, type ReactNode } from 'react'
import { Activity, LoaderCircle } from 'lucide-react'
import { BackButton } from './page-back.tsx'
import { canAddress, canFrequency, type RouteCanMessage } from './route-can-data.ts'
import type { RouteDbc } from './route-dbc.ts'
import { RouteCanTable } from './route-can-table.tsx'
import { RouteCanDetails } from './route-can-details.tsx'
import './route-cabana.css'

export function CanPanels({
  messages,
  dbc,
  time,
  ready,
  onSeek,
  loading,
  error,
  empty,
  emptyAction,
  notice,
  onRetry,
  catalogVersion,
}: {
  messages?: RouteCanMessage[]
  catalogVersion?: number
  dbc?: RouteDbc
  time: number
  ready: boolean
  onSeek: (time: number) => void
  loading?: string
  error?: string
  empty?: ReactNode
  emptyAction?: ReactNode
  notice?: ReactNode
  onRetry?: () => void
}) {
  const [selected, setSelected] = useState('')
  const [view, setView] = useState<'messages' | 'logs'>('messages')
  const message = messages?.find((message) => message.key === selected)
  const definition = message ? dbc?.messages.get(message.address) : undefined
  return (
    <div className={`route-can-panels${message && !error && !empty ? ' has-selection' : ''}`}>
      <section className="route-can-list" aria-label="CAN messages">
        {loading ? (
          <div className="route-can-loading" role="status">
            <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
            <span>{loading}</span>
          </div>
        ) : null}
        {notice ? (
          <p className="route-can-notice" role="status">
            {notice}
          </p>
        ) : null}
        <div className="route-can-message-scroll" aria-busy={!!loading}>
          {error ? (
            <div className="route-can-empty" role="alert">
              <p>{error}</p>
              {onRetry ? <button onClick={onRetry}>Retry</button> : null}
            </div>
          ) : empty ? (
            <div className="route-can-empty">
              <Activity size={26} />
              <p>{empty}</p>
              {emptyAction}
            </div>
          ) : messages ? (
            <RouteCanTable messages={messages} dbc={dbc} selected={selected} onSelect={setSelected} time={time} ready={ready} catalogVersion={catalogVersion} />
          ) : null}
        </div>
      </section>
      <section className="route-can-details" aria-label="CAN message details">
        {message ? (
          <>
            <header>
              <BackButton className="route-can-back" label="Back to CAN messages" onClick={() => setSelected('')} />
              <div>
                <h3>
                  {definition?.name ?? canAddress(message.address)}
                  {definition?.node ? ` (${definition.node})` : ''}
                </h3>
                <span>
                  {canAddress(message.address)} · Bus {message.bus}
                  {ready ? ` · ${Math.round(canFrequency(message.samples, time))} Hz` : ''}
                </span>
              </div>
              <select className="route-can-view" aria-label="Message view" value={view} onChange={(event) => setView(event.target.value === 'logs' ? 'logs' : 'messages')}>
                <option value="messages">Messages</option>
                <option value="logs">Logs</option>
              </select>
            </header>
            <RouteCanDetails key={message.key} message={message} definition={definition} time={time} ready={ready} view={view} onSeek={onSeek} />
          </>
        ) : (
          <div className="route-can-empty route-can-pick">
            <Activity size={32} />
            <h3>Select a CAN message</h3>
            <p>Inspect its signals, bytes, bits, and received frames.</p>
          </div>
        )}
      </section>
    </div>
  )
}
