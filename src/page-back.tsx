import { ChevronLeft } from 'lucide-react'
import { Link } from 'react-router'
import type { ButtonHTMLAttributes } from 'react'
import { Button } from './ui.tsx'
import './page-layout.css'

// `icon-frame` keeps the round frame that index.css removes from other icon-only buttons.
export function BackButton({ label = 'Back', className = '', ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label?: string }) {
  return (
    <Button {...props} className={`page-back icon-frame ${className}`.trim()} aria-label={label} title={label}>
      <ChevronLeft size={22} aria-hidden="true" />
    </Button>
  )
}

export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="page-back" aria-label={label} title={label}>
      <ChevronLeft size={22} aria-hidden="true" />
    </Link>
  )
}
