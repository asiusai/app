import { ScreenOrientation } from '@capacitor/screen-orientation'
import { Capacitor } from '@capacitor/core'

async function waitForOrientation(type: string) {
  const orientation = matchMedia(`(orientation: ${type.startsWith('landscape') ? 'landscape' : 'portrait'})`)
  if (orientation.matches) return
  await new Promise<void>((resolve) => {
    const changed = () => {
      if (orientation.matches) done()
    }
    const done = () => {
      clearTimeout(timer)
      orientation.removeEventListener('change', changed)
      resolve()
    }
    const timer = setTimeout(done, 3000)
    orientation.addEventListener('change', changed)
  })
}

// Serialize native requests so a late lock cannot keep the phone rotated after exit.
export class VideoOrientation {
  private pending = Promise.resolve()
  private previous?: Awaited<ReturnType<typeof ScreenOrientation.orientation>>['type']

  constructor(
    private screen: Pick<typeof ScreenOrientation, 'lock' | 'unlock' | 'orientation'>,
    private restore = false,
    private rotated = waitForOrientation,
  ) {}

  set(fullscreen: boolean) {
    this.pending = this.pending
      .then(async () => {
        if (fullscreen) {
          if (this.restore && !this.previous) this.previous = (await this.screen.orientation()).type
          await this.screen.lock({ orientation: 'landscape' })
        } else {
          const previous = this.previous
          this.previous = undefined
          try {
            // Android can retain landscape with auto-rotate off after a plain unlock.
            if (previous) {
              await this.screen.lock({ orientation: previous })
              await this.rotated(previous)
            }
          } finally {
            await this.screen.unlock()
          }
        }
      })
      .catch(() => {})
    return this.pending
  }
}

export const videoOrientation = new VideoOrientation(ScreenOrientation, Capacitor.isNativePlatform())
