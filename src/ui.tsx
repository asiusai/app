import { ChevronDown } from 'lucide-react'
import { type ButtonHTMLAttributes, type ReactNode, useId } from 'react'

const join = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ')

type ButtonVariant = 'plain' | 'primary' | 'secondary' | 'danger' | 'icon'

// The variant styles are in index.css (`@layer components`), so utility classes on a button override them.
const buttonVariants: Record<ButtonVariant, string> = {
  plain: '',
  primary: 'app-button app-button-primary',
  secondary: 'app-button app-button-secondary',
  danger: 'app-button app-button-danger',
  icon: 'app-icon-button',
}

// A disabled primary button keeps full opacity; its disabled colors are in index.css.
export const Button = ({ className, type = 'button', variant = 'plain', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) => (
  <button type={type} className={join('outline-none disabled:cursor-not-allowed', variant !== 'primary' && 'disabled:opacity-40', buttonVariants[variant], className)} {...props} />
)

export const IconButton = ({ label, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & { label: string }) => <Button variant="icon" aria-label={label} title={props.title ?? label} {...props} />

export const Popover = ({ ariaLabel, children, className, onClose, open }: { ariaLabel: string; children: ReactNode; className?: string; onClose: () => void; open: boolean }) =>
  open ? (
    <>
      <Button aria-label={`Close ${ariaLabel}`} className="fixed inset-0 z-10 cursor-default bg-transparent" onClick={onClose} />
      <div className={join('app-popover', className)}>{children}</div>
    </>
  ) : null

export const ToggleRow = ({
  checked,
  className,
  description,
  disabled,
  label,
  locked,
  onChange,
}: {
  checked: boolean
  className?: string
  description?: ReactNode
  disabled?: boolean
  label: ReactNode
  locked?: boolean
  onChange: (checked: boolean) => void
}) => {
  const id = useId()
  return (
    <Button
      role="switch"
      aria-checked={checked}
      aria-labelledby={description ? `${id}-label` : undefined}
      aria-describedby={description ? `${id}-description` : undefined}
      disabled={disabled || locked}
      data-locked={locked ? 'true' : undefined}
      className={join('app-toggle-row', locked && 'disabled:opacity-100', className)}
      onClick={() => onChange(!checked)}
    >
      <span className="app-row-text">
        <span className="app-row-label" id={`${id}-label`}>
          {label}
        </span>
        {description ? (
          <span className="app-row-description" id={`${id}-description`}>
            {description}
          </span>
        ) : null}
      </span>
      <span className="app-switch-track" aria-hidden="true">
        <span className="app-switch-thumb" />
      </span>
    </Button>
  )
}

export type SegmentedOption<T extends string | number> = { value: T; label: ReactNode; icon?: ReactNode }

export const SegmentedControl = <T extends string | number>({
  ariaLabel,
  className,
  disabled,
  onChange,
  options,
  value,
}: {
  ariaLabel?: string
  className?: string
  disabled?: boolean
  onChange: (value: T) => void
  options: readonly SegmentedOption<T>[]
  value?: T
}) => (
  <div role="group" aria-label={ariaLabel} className={join('app-segmented', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
    {options.map((option) => (
      <Button key={option.value} aria-pressed={value === option.value} disabled={disabled} className="app-segment" onClick={() => onChange(option.value)}>
        {option.icon}
        {option.label}
      </Button>
    ))}
  </div>
)

export type SelectOption<T extends string | number> = { value: T; label: string; disabled?: boolean }

export const Select = <T extends string | number>({
  id,
  ariaLabel,
  className,
  disabled,
  onChange,
  options,
  value,
}: {
  id?: string
  ariaLabel: string
  className?: string
  disabled?: boolean
  onChange: (value: T) => void
  options: readonly SelectOption<T>[]
  value: T
}) => {
  return (
    <div className={join('app-select', className)}>
      <select
        id={id}
        aria-label={ariaLabel}
        className="settings-input"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const selected = options[event.currentTarget.selectedIndex]
          if (selected) onChange(selected.value)
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown size={16} aria-hidden="true" className="app-select-chevron" />
    </div>
  )
}
