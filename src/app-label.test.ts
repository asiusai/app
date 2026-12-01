import { describe, expect, it } from 'bun:test'
import { appLabel } from './app-label.ts'

describe('automatic pairing labels', () => {
  it.each([
    ['android', 'Chrome/140.0 Linux', 0, 'Android app'],
    ['ios', 'Safari/605.1 iPhone', 0, 'iOS app'],
    ['web', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36', 0, 'Chrome on Linux'],
    ['web', 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36', 5, 'Chrome on Android'],
    ['web', 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0', 0, 'Edge on Windows'],
    ['web', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140.0 Mobile Safari/604.1', 5, 'Chrome on iPhone'],
    ['web', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) FxiOS/140.0 Mobile Safari/604.1', 5, 'Firefox on iPhone'],
    ['web', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1', 5, 'Safari on iPad'],
    ['web', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1', 0, 'Safari on macOS'],
    ['web', 'Mozilla/5.0 (Linux; Android 16) SamsungBrowser/28.0 Chrome/140.0 Safari/537.36', 5, 'Samsung Internet on Android'],
    ['web', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Tesla/2026.1', 1, 'Tesla browser'],
    ['web', 'QtCarBrowser/1.0 Chrome/140.0', 1, 'QtCarBrowser'],
    ['web', '', 0, 'Browser'],
  ])('labels %s / %s', (platform, userAgent, maxTouchPoints, expected) => {
    expect(appLabel({ platform, userAgent, maxTouchPoints })).toBe(expected)
  })
})
