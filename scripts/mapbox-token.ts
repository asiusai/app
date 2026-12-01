import { readFileSync } from 'node:fs'

export function publicMapboxToken(target: 'web' | 'app') {
  const name = target === 'web' ? 'MAPBOX_WEB_TOKEN' : 'MAPBOX_APP_TOKEN'
  let local = ''
  try {
    local = readFileSync(new URL('../.env.native.local', import.meta.url), 'utf8')
  } catch {
    /* Optional local build configuration. */
  }
  const token = process.env[name] ?? local.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1]?.trim()
  if (!token || !/^pk\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error(`Set ${name} to a public Mapbox read token. Secret tokens are not allowed.`)
  return token
}
