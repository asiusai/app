import { Capacitor } from '@capacitor/core'

type AppEnvironment = {
  platform: string
  userAgent: string
  maxTouchPoints: number
}

export const appLabel = (
  environment: AppEnvironment = {
    platform: Capacitor.getPlatform(),
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    maxTouchPoints: typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
  },
): string => {
  const { platform, userAgent: ua, maxTouchPoints } = environment
  if (platform === 'android') return 'Android app'
  if (platform === 'ios') return 'iOS app'
  if (/Tesla/i.test(ua)) return 'Tesla browser'
  if (/QtCarBrowser/i.test(ua)) return 'QtCarBrowser'

  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)
      ? 'iPad'
      : /iPhone|iPod/i.test(ua)
        ? 'iPhone'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /CrOS/i.test(ua)
            ? 'ChromeOS'
            : /Macintosh|Mac OS X/i.test(ua)
              ? 'macOS'
              : /Linux/i.test(ua)
                ? 'Linux'
                : ''
  const browser = /Edg(?:e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /(?:OPR|OPiOS)\//.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /(?:Firefox|FxiOS)\//.test(ua)
          ? 'Firefox'
          : /(?:Chrome|CriOS)\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser'
  return os ? `${browser} on ${os}` : browser
}
