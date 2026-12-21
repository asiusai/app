import type { SoftwareError } from './software-errors.ts'

export function SoftwareErrorNotice({ error }: { error: SoftwareError | undefined }) {
  if (!error) return null
  const network = error.kind === 'network'
  const showDetails = !network && error.details.trim() !== error.message.trim()
  return (
    <section
      className={network ? 'rounded-xl border border-[var(--sheet-border)] bg-[var(--sheet-panel)] p-4' : 'rounded-xl border border-red-500/20 bg-red-500/10 p-4'}
      aria-label="Software update error"
    >
      <div role={network ? 'status' : 'alert'}>
        <h3 className={network ? 'text-sm font-semibold text-[var(--sheet-text)]' : 'text-sm font-semibold text-red-400'}>{error.title}</h3>
        <p className="mt-1 text-sm leading-5 text-[var(--sheet-muted)]">{error.message}</p>
      </div>
      {showDetails ? (
        <details className="mt-3 text-xs text-[var(--sheet-muted)]">
          <summary className="cursor-pointer py-1">Technical details</summary>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/10 p-3 text-xs">{error.details}</pre>
        </details>
      ) : null}
    </section>
  )
}
