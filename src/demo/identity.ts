// The demo recording's owner (tools/demo-recording in the monorepo). recording.test.ts checks it.
export const DEMO_DEVICE_PUBLIC_KEY = '1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC'
export const DEMO_INVITATION_PREFIX = 'asius-demo.'

/** A pairing invitation for the demo device. It opens the local demo only, never real device access. */
export const createDemoInvitation = () => DEMO_INVITATION_PREFIX + btoa(JSON.stringify({ device: DEMO_DEVICE_PUBLIC_KEY, expires: Date.now() + 300000, nonce: crypto.randomUUID() }))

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

/** The demo link, a demo device page, or a demo invitation or share starts the demo device. */
export function demoRequested(location: Pick<Location, 'pathname' | 'hash'>) {
  const fragment = new URLSearchParams(location.hash.slice(1))
  return (
    location.pathname === '/pair/demo' ||
    location.pathname.split('/')[1] === DEMO_DEVICE_PUBLIC_KEY ||
    !!demoInvitation(fragment.get('token') ?? '') ||
    fragment.get('share')?.split('.')[2] === DEMO_DEVICE_PUBLIC_KEY
  )
}
