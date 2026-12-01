export const DEMO_DEVICE_PUBLIC_KEY = 'EWWJMCUDYtbmAAWV86rpzymokKmcAyQAvdBEgUh6uLSo'
export const DEMO_INVITATION_PREFIX = 'asius-demo.'

export function demoInvitation(token: string) {
  if (!token.startsWith(DEMO_INVITATION_PREFIX) || token.length > 2048) return
  try {
    const value = JSON.parse(atob(token.slice(DEMO_INVITATION_PREFIX.length)))
    if (value.device !== DEMO_DEVICE_PUBLIC_KEY || typeof value.nonce !== 'string' || !/^[\da-f-]{36}$/.test(value.nonce) || typeof value.expires !== 'number' || value.expires <= Date.now() || value.expires > Date.now() + 300000) return
    return { publicKey: DEMO_DEVICE_PUBLIC_KEY, pairToken: token }
  } catch {
    return
  }
}
