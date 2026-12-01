import { Check, ChevronDown } from 'lucide-react'
import { type ButtonHTMLAttributes, type ReactNode, useId, useState } from 'react'

const join = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ')

type ButtonVariant = 'plain' | 'primary' | 'secondary' | 'danger' | 'icon'

const buttonVariants: Record<ButtonVariant, string> = {
  plain: '',
  primary: 'min-h-11 rounded-xl bg-blue-500 px-4 text-sm font-medium text-white active:bg-blue-400 disabled:opacity-40',
  secondary: 'min-h-11 rounded-xl border border-white/[0.1] bg-white/[0.025] px-4 text-sm font-medium text-zinc-300 active:bg-white/[0.07] disabled:opacity-40',
  danger: 'min-h-11 rounded-xl border border-red-500/25 bg-red-500/10 px-4 text-sm font-medium text-red-400 active:bg-red-500/20 disabled:opacity-40',
  icon: 'grid size-10 shrink-0 place-items-center rounded-xl text-zinc-400 active:bg-white/[0.06] disabled:opacity-40',
}

export const Button = ({ className, type = 'button', variant = 'plain', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) => (
  <button type={type} className={join('outline-none disabled:cursor-not-allowed disabled:opacity-40', buttonVariants[variant], className)} {...props} />
)

export const IconButton = ({ label, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & { label: string }) => <Button variant="icon" aria-label={label} title={props.title ?? label} {...props} />

export const Popover = ({ ariaLabel, children, className, onClose, open }: { ariaLabel: string; children: ReactNode; className?: string; onClose: () => void; open: boolean }) =>
  open ? (
    <>
      <Button aria-label={`Close ${ariaLabel}`} className="fixed inset-0 z-10 cursor-default bg-transparent" onClick={onClose} />
      <div className={className}>{children}</div>
    </>
  ) : null

export const Switch = ({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange?: (checked: boolean) => void }) => (
  <Button
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    className={join('app-switch-track relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40', checked ? 'bg-blue-500' : 'bg-zinc-700')}
    onClick={(event) => {
      event.stopPropagation()
      onChange?.(!checked)
    }}
  >
    <span className={join('app-switch-thumb absolute top-1 size-4 rounded-full bg-white shadow transition', checked ? 'left-6' : 'left-1')} />
  </Button>
)

export const ToggleRow = ({ checked, className, disabled, label, onChange }: { checked: boolean; className?: string; disabled?: boolean; label: ReactNode; onChange: (checked: boolean) => void }) => (
  <Button
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    className={join('flex min-h-[3.25rem] w-full cursor-pointer items-center justify-between border-b border-white/[0.07] last:border-b-0', className)}
    onClick={() => onChange(!checked)}
  >
    <span className="text-[0.95rem] font-medium">{label}</span>
    <span className={join('app-switch-track relative h-6 w-11 shrink-0 rounded-full transition', checked ? 'bg-blue-500' : 'bg-zinc-700')}>
      <span className={join('app-switch-thumb absolute top-1 size-4 rounded-full bg-white shadow transition', checked ? 'left-6' : 'left-1')} />
    </span>
  </Button>
)

export type SegmentedOption<T extends string | number> = { value: T; label: ReactNode; icon?: ReactNode }

export const SegmentedControl = <T extends string | number>({ className, disabled, onChange, options, value }: { className?: string; disabled?: boolean; onChange: (value: T) => void; options: readonly SegmentedOption<T>[]; value: T }) => (
  <div role="group" className={join('grid rounded-2xl border border-white/[0.08] bg-white/[0.035] p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
    {options.map((option) => (
      <Button
        key={option.value}
        aria-pressed={value === option.value}
        disabled={disabled}
        className={join(
          'flex min-h-10 items-center justify-center gap-2 rounded-xl px-2 text-center text-sm font-medium transition disabled:opacity-40',
          value === option.value ? 'bg-blue-500 text-white shadow-lg shadow-blue-950/20' : 'text-zinc-500',
        )}
        onClick={() => onChange(option.value)}
      >
        {option.icon}
        {option.label}
      </Button>
    ))}
  </div>
)

export type SelectOption<T extends string | number> = { value: T; label: ReactNode; disabled?: boolean }

export const Select = <T extends string | number>({
  ariaLabel,
  className,
  disabled,
  onChange,
  options,
  value,
}: {
  ariaLabel: string
  className?: string
  disabled?: boolean
  onChange: (value: T) => void
  options: readonly SelectOption<T>[]
  value: T
}) => {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const selected = options.find((option) => option.value === value)

  return (
    <div className={join('relative', className)}>
      {open ? <Button aria-label={`Close ${ariaLabel}`} className="fixed inset-0 z-20 cursor-default" onClick={() => setOpen(false)} /> : null}
      <Button
        aria-label={ariaLabel}
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="listbox"
        role="combobox"
        disabled={disabled}
        className={join('relative z-30 flex h-12 w-full items-center justify-between rounded-xl border bg-white/[0.035] px-3 text-left text-sm transition-colors', open ? 'border-blue-500/60' : 'border-white/[0.08]')}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="truncate">{selected?.label}</span>
        <ChevronDown size={16} className={join('shrink-0 text-zinc-500 transition-transform', open && 'rotate-180')} />
      </Button>
      {open ? (
        <div id={menuId} role="listbox" aria-label={ariaLabel} className="app-select-menu absolute left-0 right-0 top-[calc(100%+0.5rem)] z-30 overflow-hidden rounded-xl border border-white/[0.1] p-1 shadow-2xl shadow-black/60">
          {options.map((option) => (
            <Button
              key={option.value}
              role="option"
              disabled={option.disabled}
              aria-selected={value === option.value}
              className={join('app-select-option flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left text-sm active:bg-white/[0.04]', value === option.value && 'is-selected')}
              onClick={() => {
                onChange(option.value)
                setOpen(false)
              }}
            >
              <span className="truncate">{option.label}</span>
              {value === option.value ? <Check size={16} className="shrink-0 text-blue-400" /> : null}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
