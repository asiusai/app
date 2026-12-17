import { Eraser, LockKeyhole, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { deviceErrorMessage, methodUnavailable } from './device-errors.ts'
import { SettingsInput, SettingsTextarea } from './settings-fields.tsx'
import { IconButton, SegmentedControl, Select } from './ui.tsx'
import './parameter-editor.css'

type Props = { client: AppClient; device: string; disabled: boolean }
type ParamType = 'bool' | 'int' | 'float' | 'json' | 'string' | 'unset'
type ParamEntry = { name: string; value: unknown; type: ParamType }

const parameterTypes: Record<ParamType, string> = {
  bool: 'Boolean',
  int: 'Integer',
  float: 'Decimal',
  string: 'Text',
  json: 'JSON',
  unset: 'Not set',
}

const booleanOptions = [
  { value: 'false', label: 'Off' },
  { value: 'true', label: 'On' },
]

function inferType(value: unknown): ParamType {
  if (value === null || value === undefined) return 'unset'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float'
  if (typeof value === 'object') return 'json'
  return 'string'
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function parseDraft(type: ParamType, text: string): { value?: unknown; error?: string } {
  if (type === 'bool') {
    if (text === 'true' || text === 'false') return { value: text === 'true' }
    return { error: 'Choose on or off.' }
  }
  if (type === 'int') {
    if (/^[+-]?\d+$/.test(text.trim())) return { value: Number(text.trim()) }
    return { error: 'Enter a whole number.' }
  }
  if (type === 'float') {
    const trimmed = text.trim()
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) && Number.isFinite(Number(trimmed))) return { value: Number(trimmed) }
    return { error: 'Enter a finite number.' }
  }
  if (type === 'json') {
    try {
      const parsed = JSON.parse(text, (_key, item) => {
        if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Invalid number')
        return item
      })
      if (parsed !== null && typeof parsed === 'object') return { value: parsed }
    } catch {}
    return { error: 'Enter a valid JSON object or array.' }
  }
  return { value: text }
}

function ParameterRow({ client, device, entry, disabled, onSaved }: Props & { entry: ParamEntry; onSaved: (name: string, value: unknown) => void }) {
  const { name, type, value: rawValue } = entry
  const original = formatValue(rawValue)
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const writing = useRef(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the draft when the device value changes
  useEffect(() => {
    setDraft(undefined)
    setError('')
  }, [rawValue])

  const reason = disabled ? 'Device disconnected' : ''
  const edited = !reason && draft !== undefined
  const value = edited ? draft : original
  const validation = edited ? parseDraft(type, value).error : undefined
  const readOnly = !!reason || busy

  const edit = (next: string) => {
    setDraft(next)
    setError('')
  }

  const save = async (next: string | null) => {
    if (readOnly || writing.current || (next === null && rawValue === null)) return
    let payload: unknown = null
    if (next !== null) {
      const parsed = parseDraft(type, next)
      if (parsed.error) {
        setError(parsed.error)
        return
      }
      if (rawValue !== null && next === original) {
        setDraft(undefined)
        return
      }
      payload = parsed.value
    }
    writing.current = true
    setBusy(true)
    setError('')
    try {
      await client.callMethod(device, 'setParams', { params: { [name]: payload } })
      setDraft(undefined)
      onSaved(name, payload)
    } catch (failure) {
      if (type === 'bool') setDraft(undefined)
      setError(deviceErrorMessage(failure))
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  const commit = () => {
    if (edited) void save(value)
  }

  const multiline = type === 'json' || original.includes('\n') || original.length > 160
  const placeholder = rawValue === null ? 'Not set' : 'Empty'
  const field = { 'aria-label': name, 'aria-invalid': Boolean(validation || error), readOnly, placeholder, title: reason || undefined }

  return (
    <div className="parameter-row">
      <div className="parameter-identity">
        <strong>{name}</strong>
        {reason ? (
          <span>
            <LockKeyhole size={12} aria-label={reason} />
          </span>
        ) : null}
      </div>
      <div className="parameter-controls">
        {type === 'bool' && !reason ? (
          <SegmentedControl
            ariaLabel={name}
            className="parameter-boolean"
            value={value}
            options={booleanOptions}
            disabled={busy}
            onChange={(next) => {
              edit(next)
              void save(next)
            }}
          />
        ) : multiline ? (
          <SettingsTextarea {...field} className={type === 'string' ? '' : 'parameter-code'} rows={value ? 3 : 1} spellCheck={false} value={value} onBlur={commit} onChange={(event) => edit(event.target.value)} />
        ) : (
          <SettingsInput
            {...field}
            type="text"
            inputMode={type === 'int' ? 'numeric' : type === 'float' ? 'decimal' : 'text'}
            autoComplete="off"
            value={type === 'bool' && value ? (value === 'true' ? 'On' : 'Off') : value}
            onCommit={commit}
            onChange={(event) => edit(event.target.value)}
          />
        )}
        {!reason && rawValue !== null && (
          <IconButton label={`Clear ${name}`} disabled={readOnly} onMouseDown={(event) => event.preventDefault()} onClick={() => void save(null)}>
            <Eraser size={15} />
          </IconButton>
        )}
      </div>
      {(error || validation) && (
        <p className="parameter-error" role="alert">
          {error || validation}
        </p>
      )}
    </div>
  )
}

export function ParameterEditor({ client, device, disabled }: Props) {
  const [parameters, setParameters] = useState<ParamEntry[]>([])
  const [search, setSearch] = useState('')
  const [type, setType] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)

  const refresh = useCallback(async () => {
    request.current?.abort()
    if (disabled) return
    const abort = new AbortController()
    request.current = abort
    setLoading(true)
    setError('')
    try {
      const result = (await client.callMethod(device, 'getParams')) as Record<string, unknown>
      if (abort.signal.aborted) return
      const entries = Object.entries(result)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, value]): ParamEntry => ({ name, value, type: inferType(value) }))
      setParameters(entries)
    } catch (failure) {
      if (!abort.signal.aborted) {
        setError(methodUnavailable(failure) ? 'The installed software does not provide parameters.' : deviceErrorMessage(failure))
      }
    } finally {
      if (request.current === abort) setLoading(false)
    }
  }, [client, device, disabled])

  useEffect(() => {
    void refresh()
    return () => request.current?.abort()
  }, [refresh])

  const visible = parameters.filter((entry) => entry.name.toLowerCase().includes(search.toLowerCase()) && (!type || entry.type === type))
  return (
    <section className="parameter-editor device-settings-section" aria-label="Program parameters">
      <div className="parameter-heading">
        <div>
          <h2>Program parameters</h2>
          <p>{loading ? 'Loading…' : `${parameters.length} parameters`}</p>
        </div>
        <IconButton label="Refresh parameters" disabled={disabled || loading} onClick={() => void refresh()}>
          <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
        </IconButton>
      </div>
      <div className="parameter-filters">
        <label>
          <Search size={17} />
          <SettingsInput aria-label="Search parameters" type="search" placeholder="Search parameters" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <Select ariaLabel="Parameter type" value={type} onChange={setType} options={[{ value: '', label: 'All types' }, ...Object.entries(parameterTypes).map(([value, label]) => ({ value, label }))]} />
      </div>
      {disabled ? <p className="parameter-status">Connect to the device over Bluetooth or the internet.</p> : null}
      {error ? (
        <p role="alert" className="parameter-error">
          {error}
        </p>
      ) : null}
      <div className="parameter-list">
        {visible.map((entry) => (
          <ParameterRow
            key={entry.name}
            client={client}
            device={device}
            disabled={disabled}
            entry={entry}
            onSaved={(name, value) => {
              setParameters((entries) => entries.map((item) => (item.name === name ? { name, value, type: inferType(value) } : item)))
            }}
          />
        ))}
      </div>
      {!loading && !error && !visible.length ? <p className="parameter-status">{parameters.length ? 'No matching parameters.' : 'No parameters available.'}</p> : null}
    </section>
  )
}
