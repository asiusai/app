import { createPrivateKey, sign } from 'node:crypto'

export const required = (name: string) => {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}
export const query = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params)}`
export const ref = (type: string, id: string) => ({ type, id })
export type Resource = {
  type: string
  id: string
  attributes: Record<string, any>
  relationships?: Record<string, { data: { type: string; id: string } | null }>
}
export type Api = (path: string, method?: string, body?: unknown) => Promise<any>

export function appStoreApi(): Api {
  const key = createPrivateKey(Buffer.from(required('APP_STORE_CONNECT_API_KEY_BASE64'), 'base64'))
  const keyId = required('APP_STORE_CONNECT_KEY_ID')
  const issuer = required('APP_STORE_CONNECT_ISSUER_ID')
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return async (path, method = 'GET', body) => {
    const url = new URL(path, 'https://api.appstoreconnect.apple.com/v1/')
    if (url.origin !== 'https://api.appstoreconnect.apple.com' || !url.pathname.startsWith('/v1/')) throw new Error('Invalid App Store API URL')
    const now = Math.floor(Date.now() / 1000)
    const payload = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({ iss: issuer, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`
    const token = `${payload}.${sign('sha256', Buffer.from(payload), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
    const response = await fetch(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) {
      const error = (await response.json()) as any
      throw new Error(`${method} ${url.pathname}: ${response.status} ${error.errors?.map((e: any) => `${e.code}: ${e.detail}`).join('; ')}`)
    }
    return response.status === 204 ? undefined : response.json()
  }
}

export async function list(api: Api, path: string): Promise<Resource[]> {
  const result: Resource[] = []
  let next: string | undefined = path
  while (next) {
    const page = await api(next)
    result.push(...page.data)
    next = page.links?.next
  }
  return result
}
