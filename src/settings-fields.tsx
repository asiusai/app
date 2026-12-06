import { type ComponentProps, type ReactNode, useId, useRef, useState } from 'react'
import { Button } from './ui.tsx'

type FieldProps = { label: string; htmlFor?: string; children: ReactNode; className?: string; hint?: ReactNode }

export function SettingsField({ label, htmlFor, children, className = '', hint }: FieldProps) {
  const labelId = useId()
  return (
    <div className={`settings-field ${className}`.trim()} role={htmlFor ? undefined : 'group'} aria-labelledby={htmlFor ? undefined : labelId}>
      {htmlFor ? (
        <label className="settings-label" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="settings-label" id={labelId}>
          {label}
        </span>
      )}
      <div className="settings-field-control">{children}</div>
      {hint ? <p className="settings-hint">{hint}</p> : null}
    </div>
  )
}

export function SettingsInput({ className = '', type = 'text', onCommit, onKeyDown, onBlur, ...props }: ComponentProps<'input'> & { onCommit?: () => void }) {
  return (
    <input
      {...props}
      type={type}
      className={`settings-input ${className}`.trim()}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (onCommit && event.key === 'Enter' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      onBlur={(event) => {
        onBlur?.(event)
        if (!event.currentTarget.disabled) onCommit?.()
      }}
    />
  )
}

export function SettingsTextarea({ className = '', ...props }: ComponentProps<'textarea'>) {
  return <textarea {...props} className={`settings-input ${className}`.trim()} />
}

type AutosaveProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange'> & {
  label: string
  value: string
  onSave: (value: string) => Promise<void> | void
}

export function AutosaveField({ label, value, onSave, id, disabled, ...props }: AutosaveProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const commit = async () => {
    if (pending.current || disabled || draft === undefined) return
    if (draft === value) {
      setDraft(undefined)
      return
    }
    pending.current = true
    setSaving(true)
    try {
      await onSave(draft)
      setDraft(undefined)
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this setting.')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  return (
    <SettingsField label={label} htmlFor={inputId}>
      <SettingsInput
        {...props}
        id={inputId}
        value={draft ?? value}
        disabled={disabled || saving}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${inputId}-error` : undefined}
        onChange={(event) => {
          setDraft(event.target.value)
          setError('')
        }}
        onCommit={() => void commit()}
      />
      {error && (
        <p id={`${inputId}-error`} role="alert" className="settings-error">
          {error}
        </p>
      )}
    </SettingsField>
  )
}

export function SaveField({ label, value, onSave, id, disabled, ...props }: AutosaveProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const current = draft ?? value
  const changed = current !== value
  const locked = disabled || saving
  return (
    <SettingsField label={label} htmlFor={inputId}>
      <form
        className="flex items-center gap-2"
        onSubmit={async (event) => {
          event.preventDefault()
          if (locked || !changed) return
          setSaving(true)
          setError('')
          try {
            await onSave(current)
            setDraft(undefined)
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'Could not save this setting.')
          } finally {
            setSaving(false)
          }
        }}
      >
        <SettingsInput
          {...props}
          id={inputId}
          value={current}
          readOnly={locked}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : undefined}
          onChange={(event) => {
            setDraft(event.target.value)
            setError('')
          }}
        />
        <Button type="submit" variant="primary" disabled={locked || !changed}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </form>
      {error && (
        <p id={`${inputId}-error`} role="alert" className="settings-error">
          {error}
        </p>
      )}
    </SettingsField>
  )
}
