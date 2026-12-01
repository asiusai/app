import { Check, Copy, SquareActivity, Star } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { routePath, type RouteClip } from './route-location.ts'
import { IconButton } from './ui.tsx'

export function RouteActions({
  owner,
  routeId,
  clip,
  cabana,
  canInspect,
  onCabana,
  preserved,
  onPreserve,
  preservationError,
  preservationBusy,
  children,
}: {
  owner: string
  routeId: string
  clip: RouteClip
  cabana: boolean
  canInspect: boolean
  onCabana: (active: boolean) => void
  preserved?: boolean
  onPreserve?: () => void
  preservationError?: string
  preservationBusy?: boolean
  children?: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const copy = async () => {
    try {
      setError('')
      await navigator.clipboard.writeText(new URL(routePath(owner, routeId, clip), location.origin).href)
      setCopied(true)
    } catch {
      setError('Could not copy the route link. Try again.')
    }
  }
  return (
    <div className="route-heading-actions" role="group" aria-label="Route actions">
      {onPreserve ? (
        <IconButton label={preserved ? 'Stop preserving route' : 'Preserve route'} className="route-preserved-button" aria-pressed={preserved} disabled={preservationBusy} onClick={onPreserve}>
          <Star size={20} fill={preserved ? 'currentColor' : 'none'} />
        </IconButton>
      ) : null}
      {canInspect ? (
        <IconButton label="Cabana" aria-pressed={cabana} onClick={() => onCabana(!cabana)}>
          <SquareActivity size={19} />
        </IconButton>
      ) : null}
      <IconButton label={copied ? 'Link copied' : 'Copy route link'} onClick={() => void copy()}>
        {copied ? <Check size={19} /> : <Copy size={19} />}
      </IconButton>
      {children}
      {error || preservationError ? (
        <div className="route-action-error route-error" role="alert">
          {error ? <p>{error}</p> : null}
          {preservationError ? <p>{preservationError}</p> : null}
        </div>
      ) : null}
    </div>
  )
}
