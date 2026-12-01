import { createSign } from 'node:crypto'
import { appendFile } from 'node:fs/promises'

// Internal App Sharing installs release builds through Play.
const apk = Bun.file(process.argv[2] ?? '')
if (!(await apk.exists())) throw new Error('Supply the release APK path')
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
})
if (!auth.ok) throw new Error(`Google authentication failed (${auth.status})`)
const token = (await auth.json()) as { access_token?: string }
if (!token.access_token) throw new Error('Google did not return an access token')

const response = await fetch('https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/internalappsharing/ai.asius.app/artifacts/apk?uploadType=media', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/vnd.android.package-archive' },
  body: apk,
  signal: AbortSignal.timeout(240_000),
})
if (!response.ok) {
  const error = (await response.json()) as { error?: { message?: string } }
  throw new Error(`Internal App Sharing failed (${response.status}): ${error.error?.message ?? 'No error description'}`)
}
const result = (await response.json()) as { downloadUrl: string; certificateFingerprint: string }
const url = new URL(result.downloadUrl)
if (url.protocol !== 'https:' || url.hostname !== 'play.google.com') throw new Error('Unexpected Play download URL')
console.log(`Internal release install: ${url.href}`)
console.log(`Play test certificate: ${result.certificateFingerprint}`)
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n[Install the internal Android release](${url.href})\n\nEnable Internal App Sharing in Play Store settings first. This is an Internal App Sharing test build.\n`)
}
