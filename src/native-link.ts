// Only app routes may become WebView documents. Never navigate to native proxy paths.
export function nativeLinkPath(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.origin !== 'https://app.asius.ai' || url.username || url.password) return undefined
    const path = url.pathname
    const pairing = /^\/pair(?:\/(?:qr|phone|approve|bluetooth|demo))?$/.test(path)
    const device = /^\/[1-9A-HJ-NP-Za-km-z]{43,44}(?:\/[A-Za-z0-9._-]+)*$/.test(path)
    if (path !== '/' && path !== '/settings' && !pairing && !device) return undefined
    return path + url.search + url.hash
  } catch {
    return undefined
  }
}
