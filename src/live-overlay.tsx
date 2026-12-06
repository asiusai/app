import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'

/** Home's driving overlay and border. Live fullscreen covers the Home stage, so it repeats them over the video. */
export const LiveOverlay = createContext<{ content: ReactNode; border: string } | undefined>(undefined)

/** Home's camera step for vertical swipes, also in fullscreen. Stable, so the live view does not re-render. */
export const LiveCameraSwipe = createContext<((step: 1 | -1) => void) | undefined>(undefined)

export function LiveFullscreenOverlay() {
  const overlay = useContext(LiveOverlay)
  if (!overlay) return null
  return <div className={`live-fullscreen-overlay navigation-live ${overlay.border}`}>{overlay.content}</div>
}
