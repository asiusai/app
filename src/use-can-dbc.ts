import { useEffect, useState } from 'react'
import { loadRouteDbc } from './route-dbc-loader.ts'
import type { RouteDbc } from './route-dbc.ts'

export function useCanDbc(fingerprint?: string) {
  const [state, setState] = useState<{ fingerprint: string; dbc?: RouteDbc; error?: string }>()
  useEffect(() => {
    if (!fingerprint) return
    let active = true
    void loadRouteDbc(fingerprint).then(
      (dbc) => {
        if (active) setState({ fingerprint, dbc })
      },
      () => {
        if (active) setState({ fingerprint, error: 'Could not load opendbc.' })
      },
    )
    return () => {
      active = false
    }
  }, [fingerprint])
  return state?.fingerprint === fingerprint ? state : undefined
}
