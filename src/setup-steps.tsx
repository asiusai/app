import { Check, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import './setup-steps.css'

export type StepState = 'todo' | 'active' | 'done' | 'error'

export type SetupStep = {
  title: ReactNode
  detail?: ReactNode
  state?: StepState
  /** Status, error, or controls that belong to this step. */
  children?: ReactNode
}

/** Numbered instruction steps. The app highlights the steps it knows are current. */
export function SetupSteps({ steps, label }: { steps: SetupStep[]; label: string }) {
  return (
    <ol className="setup-steps" aria-label={label}>
      {steps.map((step, index) => {
        const state = step.state ?? 'todo'
        return (
          <li key={index} className={`setup-step is-${state}`} aria-current={state === 'active' ? 'step' : undefined}>
            <span className="setup-step-badge" aria-hidden="true">
              {state === 'done' ? <Check size={14} strokeWidth={3} /> : state === 'error' ? '!' : index + 1}
            </span>
            <div className="setup-step-body">
              <strong className="setup-step-title">
                <span className="sr-only">{`Step ${index + 1}${state === 'done' ? ', done' : state === 'error' ? ', failed' : ''}: `}</span>
                {step.title}
              </strong>
              {step.detail ? <p className="setup-step-detail">{step.detail}</p> : null}
              {step.children}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** A status line inside a step: progress (blue), a blocking condition (amber), or a result (green). */
export const StepStatus = ({ children, busy = false, tone = 'progress' }: { children: ReactNode; busy?: boolean; tone?: 'progress' | 'warning' | 'success' }) => (
  <p className={`setup-step-status is-${tone}`} role="status">
    {busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
    {children}
  </p>
)

/** An error inside the step that failed. */
export const StepError = ({ message, detail }: { message: ReactNode; detail?: string }) => (
  <div className="setup-step-error" role="alert">
    <p>{message}</p>
    {detail ? (
      <details>
        <summary>Technical details</summary>
        <p>{detail}</p>
      </details>
    ) : null}
  </div>
)

/** The 8 device lights in a row, for the light pattern a step describes. */
export const DeviceLights = ({ pattern, label }: { pattern: 'blink-blue' | 'pulse-amber'; label: string }) => (
  <span className={`device-lights is-${pattern}`} role="img" aria-label={label}>
    {Array.from({ length: 8 }, (_, index) => (
      <span key={index} />
    ))}
  </span>
)
