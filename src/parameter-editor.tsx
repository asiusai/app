import { Eraser, LockKeyhole, RefreshCw, Search, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import type { DeviceParameter } from './openpilot-methods.ts'
import { encodeParameterChunk, loadParameterCatalog, loadParameterValue, parameterTypes, saveParameterValue, validateParameterValue } from './parameter-values.ts'
import { SettingsInput, SettingsTextarea } from './settings-fields.tsx'
import { IconButton, SegmentedControl, Select } from './ui.tsx'
import './parameter-editor.css'

type Props = { client: AppClient; device: string; disabled: boolean; ignitionOff: boolean }
type RevisionValue = { revision: string; value: string }
const booleanOptions = [
  { value: 'false', label: 'Off' },
  { value: 'true', label: 'On' },
]

function localDateTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : ''
}

function ParameterRow({ client, device, parameter, disabled, ignitionOff, canEdit, onSaved }: Props & { parameter: DeviceParameter; canEdit: boolean; onSaved: (parameter: DeviceParameter) => void }) {
  const { name, type, revision } = parameter
  const row = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState<RevisionValue>()
  const [draft, setDraft] = useState<RevisionValue>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const writing = useRef(false)
  const managed = parameter.readOnlyReason || (!parameterTypes[type] && 'Unsupported parameter type.')
  const reason = managed || (!canEdit && 'Read-only catalog') || (disabled && 'Device disconnected') || (parameter.requiresIgnitionOff && !ignitionOff && 'Requires ignition off')
  const usesChunks = !managed && parameter.size > 256
  const original = usesChunks ? (full?.revision === revision ? full.value : undefined) : (parameter.value ?? parameter.defaultValue ?? '')
  const loaded = original !== undefined
  useEffect(() => {
    setError('')
    if (loaded || disabled || !row.current) return
    const abort = new AbortController()
    const load = () => {
      void loadParameterValue(client, device, parameter, abort.signal)
        .then((value) => {
          if (!abort.signal.aborted) setFull({ revision: parameter.revision, value })
        })
        .catch((failure) => {
          if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
        })
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        load()
      }
    })
    observer.observe(row.current)
    return () => {
      observer.disconnect()
      abort.abort()
    }
  }, [client, device, parameter, loaded, disabled])

  const edited = !reason && draft?.revision === revision
  const value = edited ? draft.value : (original ?? '')
  const validation = edited ? validateParameterValue(type, value) : undefined
  const readOnly = !!reason || busy || !loaded
  const edit = (value: string) => {
    setDraft({ revision, value })
    setError('')
  }
  const save = async (value: string | null) => {
    if (readOnly || writing.current || (value === null && !parameter.isSet)) return
    if (value !== null && (validateParameterValue(type, value) || (parameter.isSet && value === original))) return
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const confirmed = await saveParameterValue(client, device, parameter, value)
      if (value !== null && confirmed.size > 256) setFull({ revision: confirmed.revision, value })
      setDraft(undefined)
      onSaved(confirmed)
    } catch (failure) {
      if (type === 'bool') setDraft(undefined)
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  const commit = () => {
    if (edited) void save(value)
  }
  const multiline = type === 'json' || type === 'bytes' || usesChunks || (original?.includes('\n') ?? false) || (original?.length ?? 0) > 160
  const placeholder = !loaded ? (disabled || error ? 'Value unavailable' : 'Loading…') : managed && parameter.isSet === null ? managed : parameter.isSet ? 'Empty' : 'Not set'
  const field = { 'aria-label': name, 'aria-invalid': Boolean(validation || error), readOnly, placeholder, title: reason || undefined }
  return (
    <div className="parameter-row" ref={row}>
      <div className="parameter-identity">
        <strong>{name}</strong>
        <span>
          {parameterTypes[type] ?? type}
          {!parameter.isSet && !managed && (original || usesChunks) ? ' · Default' : ''}
          {reason && <LockKeyhole size={12} aria-label={reason} />}
        </span>
      </div>
      <div className="parameter-controls">
        {type === 'bool' && !reason && loaded ? (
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
        ) : type === 'time' && !reason && loaded ? (
          <SettingsInput {...field} type="datetime-local" step="1" value={localDateTime(value)} onCommit={commit} onChange={(event) => edit(event.target.value ? new Date(event.target.value).toISOString() : '')} />
        ) : multiline && (!managed || value) ? (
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
        {!reason && type === 'bytes' && (
          <label className="parameter-file" title="Choose binary file">
            <Upload size={16} />
            <SettingsInput
              type="file"
              aria-label={`Upload ${name}`}
              disabled={readOnly}
              onChange={async (event) => {
                const input = event.currentTarget
                const file = input.files?.[0]
                input.value = ''
                if (!file) return
                if (file.size > 12 * 1024 * 1024) {
                  setError('Binary value exceeds 12 MB.')
                  return
                }
                try {
                  const encoded = encodeParameterChunk(new Uint8Array(await file.arrayBuffer()))
                  if (input.isConnected && !input.disabled) {
                    edit(encoded)
                    await save(encoded)
                  }
                } catch {
                  setError('Could not read this file.')
                }
              }}
            />
          </label>
        )}
        {!reason && parameter.isSet && (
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

export function ParameterEditor({ client, device, disabled, ignitionOff }: Props) {
  const [parameters, setParameters] = useState<DeviceParameter[]>([])
  const [total, setTotal] = useState(0)
  const [canEdit, setCanEdit] = useState(false)
  const savedWhileLoading = useRef(new Map<string, DeviceParameter>())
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
    savedWhileLoading.current.clear()
    setLoading(true)
    setError('')
    try {
      await loadParameterCatalog(client, device, abort.signal, (entries, count, editable) => {
        setCanEdit(editable)
        setParameters(entries.map((entry) => savedWhileLoading.current.get(entry.name) ?? entry))
        setTotal(count)
      })
    } catch (error) {
      if (!abort.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error)
        setError(/method not found/i.test(message) ? 'This fork does not provide parameter metadata yet. Update the device software to use this editor.' : message)
      }
    } finally {
      if (request.current === abort) setLoading(false)
    }
  }, [client, device, disabled])
  useEffect(() => {
    void refresh()
    return () => request.current?.abort()
  }, [refresh])
  const visible = parameters.filter((parameter) => parameter.name.toLowerCase().includes(search.toLowerCase()) && (!type || parameter.type === type))
  return (
    <section className="parameter-editor device-settings-section" aria-label="Openpilot parameters">
      <div className="parameter-heading">
        <div>
          <h2>Openpilot parameters</h2>
          <p>{loading ? `Loading ${parameters.length}${total ? ` of ${total}` : ''}…` : `${total} parameters`}</p>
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
      {disabled ? (
        <p className="parameter-status">Connect to the device over Bluetooth or the internet.</p>
      ) : !ignitionOff ? (
        <p className="parameter-status">SSH, test modes, software branch and destructive reset settings require ignition off. Other writable parameters remain editable.</p>
      ) : null}
      {error ? (
        <p role="alert" className="parameter-error">
          {error}
        </p>
      ) : null}
      <div className="parameter-list">
        {visible.map((parameter) => (
          <ParameterRow
            key={parameter.name}
            client={client}
            device={device}
            disabled={disabled}
            ignitionOff={ignitionOff}
            parameter={parameter}
            canEdit={canEdit}
            onSaved={(saved) => {
              savedWhileLoading.current.set(saved.name, saved)
              setParameters((entries) => entries.map((entry) => (entry.name === saved.name ? saved : entry)))
            }}
          />
        ))}
      </div>
      {!loading && !error && !visible.length ? <p className="parameter-status">{parameters.length ? 'No matching parameters.' : 'No parameters available.'}</p> : null}
    </section>
  )
}
