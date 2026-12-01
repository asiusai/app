import { createSign } from 'node:crypto'
import { appendFile } from 'node:fs/promises'

const version = process.env.ANDROID_VERSION_CODE ?? ''
if (!/^[1-9]\d{0,9}$/.test(version) || Number(version) > 2100000000) throw new Error('Supply an existing Android version code')
const credentials = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ?? '{}')
if (!credentials.client_email || !credentials.private_key) throw new Error('Google Play service account is missing')
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const issued = Math.floor(Date.now() / 1000)
const claim = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
  iss: credentials.client_email,
  scope: 'https://www.googleapis.com/auth/androidpublisher',
  aud: 'https://oauth2.googleapis.com/token',
  iat: issued,
  exp: issued + 3600,
})}`
const signature = createSign('RSA-SHA256').update(claim).sign(credentials.private_key, 'base64url')
const auth = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }),
  signal: AbortSignal.timeout(15000),
})
if (!auth.ok) throw new Error(`Google authentication failed (${auth.status})`)
const { access_token: token } = await auth.json()
if (typeof token !== 'string' || !token) throw new Error('Google did not return an access token')

async function play<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/ai.asius.app/edits${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(`Google Play ${method} ${path.replace(/^\/[^/:]+/, '/:edit')} failed (${response.status}): ${error.error?.message ?? ''}`)
  }
  return response.status === 204 ? (undefined as T) : (await response.json())
}

type Track = { releases?: { versionCodes?: string[]; status?: string; name?: string }[] }
async function edit() {
  const { id } = await play<{ id: string }>('POST', '', {})
  if (!/^[a-zA-Z0-9_-]+$/.test(id ?? '')) throw new Error('Google did not return a valid edit ID')
  return `/${id}`
}
function completed(track: Track) {
  return track.releases?.some((release) => release.status === 'completed' && release.versionCodes?.includes(version)) ?? false
}

const path = await edit()
let committed = false
try {
  const production = await play<Track>('GET', `${path}/tracks/production`)
  const release = production.releases?.find((item) => item.versionCodes?.includes(version) && item.status === 'completed')
  if (!release) throw new Error(`Build ${version} is not a completed production release in Google Play`)
  const internal = await play<Track>('GET', `${path}/tracks/internal`)
  if (internal.releases?.some((item) => item.versionCodes?.some((code) => Number(code) > Number(version)))) throw new Error('A newer Android build is already on the internal track')
  if (!completed(internal)) {
    await play('PUT', `${path}/tracks/internal`, { track: 'internal', releases: [{ name: release.name, status: 'completed', versionCodes: [version] }] })
    await play('POST', `${path}:commit`)
    committed = true
  }
} finally {
  if (!committed) await play('DELETE', path).catch(() => {})
}
const verification = await edit()
try {
  if (!completed(await play<Track>('GET', `${verification}/tracks/internal`))) throw new Error('Committed internal track does not report the requested build')
} finally {
  await play('DELETE', verification).catch(() => {})
}
const message = `Verified Google Play internal track: Android build ${version}. [Tester opt-in](https://play.google.com/apps/testing/ai.asius.app).`
console.log(message)
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`)
