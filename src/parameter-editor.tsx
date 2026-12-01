import { ChevronDown, LockKeyhole, RefreshCw, Search, Upload } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { DeviceParameter } from './openpilot-methods.ts'
import type { AppClient } from './app-client.ts'
import { encodeParameterChunk, initialParameterValue, loadParameterCatalog, loadParameterValue, parameterTypes, saveParameterValue, validateParameterValue } from './parameter-values.ts'
import { Button, IconButton, ToggleRow } from './ui.tsx'
import './parameter-editor.css'

type Props = { client: AppClient; device: string; disabled: boolean; ignitionOff: boolean }

function ParameterRow({ parameter, client, device, disabled, ignitionOff, onSaved }: Props & { parameter: DeviceParameter; onSaved: (parameter: DeviceParameter) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [baseline, setBaseline] = useState(parameter)
  const [original, setOriginal] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (disabled) request.current?.abort()
  }, [disabled])
  const readOnly = !!parameter.readOnlyReason || !parameterTypes[parameter.type]
  const validation = open && !readOnly ? validateParameterValue(parameter.type, draft) : undefined
  const changed = draft !== original || !baseline.isSet
  const load = async () => {
    request.current?.abort()
    const abort = new AbortController()
    request.current = abort
    setOpen(true)
    setLoaded(false)
    setBusy('Loading')
    setError('')
    try {
      const value = await loadParameterValue(client, device, parameter, abort.signal)
      if (abort.signal.aborted) return
      setBaseline(parameter)
      setDraft(value)
      setOriginal(value)
      setLoaded(true)
    } catch (error) {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request.current === abort) setBusy('')
    }
  }
  const save = async (clear = false) => {
    const abort = new AbortController()
    request.current = abort
    setBusy(clear ? 'Clearing' : 'Saving')
    setError('')
    try {
      const confirmed = await saveParameterValue(client, device, baseline, clear ? null : draft, abort.signal)
      if (abort.signal.aborted) return
      onSaved(confirmed)
      setBaseline(confirmed)
      setOriginal(clear ? initialParameterValue(confirmed) : draft)
      if (clear) setDraft(initialParameterValue(confirmed))
      setOpen(false)
    } catch (error) {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request.current === abort) setBusy('')
    }
  }
  const preview = readOnly
    ? 'Managed by device'
    : !parameter.isSet
      ? 'Not set'
      : parameter.type === 'bool'
        ? parameter.value === 'true'
          ? 'On'
          : 'Off'
        : parameter.value === ''
          ? 'Empty'
          : (parameter.value ?? `${Math.ceil(parameter.size / 1024)} KB`)
  const locked = disabled || (!!parameter.requiresIgnitionOff && !ignitionOff) || !!busy || readOnly || !loaded
  const dateValue = (() => {
    if (parameter.type !== 'time' || !draft) return ''
    const date = new Date(draft)
    return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : ''
  })()
  return (
    <div className={`parameter-row ${open ? 'is-open' : ''}`}>
      <Button
        className="parameter-summary"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (open) setOpen(false)
          else if (readOnly) setOpen(true)
          else void load()
        }}
        disabled={!!busy}
      >
        <span className="parameter-identity">
          <strong>{parameter.name}</strong>
          <span className="parameter-preview">{preview}</span>
        </span>
        <span className="parameter-type">{parameterTypes[parameter.type] ?? parameter.type}</span>
        {readOnly ? <LockKeyhole size={15} /> : <ChevronDown size={17} className={open ? 'rotate-180' : ''} />}
      </Button>
      {open ? (
        <div className="parameter-input-area" id={id}>
          {readOnly ? (
            <p>{parameter.readOnlyReason ?? 'Unsupported parameter type.'}</p>
          ) : busy === 'Loading' ? (
            <p role="status">Loading value…</p>
          ) : (
            <>
              {parameter.type === 'bool' ? (
                <ToggleRow label={parameter.name} checked={draft === 'true'} disabled={locked} onChange={(checked) => setDraft(String(checked))} />
              ) : parameter.type === 'time' ? (
                <>
                  <label htmlFor={`${id}-value`}>Local date and time</label>
                  <input
                    id={`${id}-value`}
                    aria-label={parameter.name}
                    type="datetime-local"
                    step="1"
                    value={dateValue}
                    disabled={locked}
                    onChange={(event) => setDraft(event.target.value ? new Date(event.target.value).toISOString() : '')}
                  />
                </>
              ) : ['json', 'bytes'].includes(parameter.type) || draft.includes('\n') || draft.length > 160 ? (
                <textarea
                  aria-label={parameter.name}
                  className={parameter.type === 'string' ? '' : 'parameter-code'}
                  rows={parameter.type === 'json' ? 8 : 4}
                  value={draft}
                  disabled={locked}
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value)}
                />
              ) : (
                <input
                  aria-label={parameter.name}
                  type="text"
                  inputMode={parameter.type === 'int' ? 'numeric' : parameter.type === 'float' ? 'decimal' : 'text'}
                  autoComplete="off"
                  value={draft}
                  disabled={locked}
                  onChange={(event) => setDraft(event.target.value)}
                />
              )}
              {parameter.type === 'bytes' ? (
                <label className={`parameter-file ${locked ? 'is-disabled' : ''}`}>
                  <Upload size={15} /> Choose binary file
                  <input
                    aria-label={`Upload ${parameter.name}`}
                    type="file"
                    disabled={locked}
                    onChange={async (event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      if (file.size > 12 * 1024 * 1024) {
                        setError('Binary value exceeds 12 MB.')
                        return
                      }
                      try {
                        setDraft(encodeParameterChunk(new Uint8Array(await file.arrayBuffer())))
                        setError('')
                      } catch {
                        setError('Could not read this file.')
                      }
                    }}
                  />
                </label>
              ) : null}
              {!parameter.isSet ? <p>{parameter.defaultValue === null ? 'No stored value.' : 'Using the device default.'}</p> : null}
              {validation ? <p className="parameter-error">{validation}</p> : null}
              <div className="parameter-actions">
                <Button variant="secondary" disabled={locked || !parameter.isSet} onClick={() => void save(true)}>
                  Clear value
                </Button>
                <Button variant="primary" disabled={locked || !changed || !!validation || !!error} onClick={() => void save()}>
                  {busy || 'Save'}
                </Button>
              </div>
            </>
          )}
          {error ? (
            <p className="parameter-error" role="alert">
              {error}{' '}
              <Button disabled={disabled || !!busy} onClick={() => void load()}>
                Reload value
              </Button>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function ParameterEditor({ client, device, disabled, ignitionOff }: Props) {
  const [parameters, setParameters] = useState<DeviceParameter[]>([])
  const [total, setTotal] = useState(0)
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
      await loadParameterCatalog(client, device, abort.signal, (entries, count) => {
        setParameters(entries)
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
          <input aria-label="Search parameters" type="search" placeholder="Search parameters" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <select aria-label="Parameter type" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">All types</option>
          {Object.entries(parameterTypes).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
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
            onSaved={(saved) => setParameters((entries) => entries.map((entry) => (entry.name === saved.name ? saved : entry)))}
          />
        ))}
      </div>
      {!loading && !error && !visible.length ? <p className="parameter-status">{parameters.length ? 'No matching parameters.' : 'No parameters available.'}</p> : null}
    </section>
  )
}
