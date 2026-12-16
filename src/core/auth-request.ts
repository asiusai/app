import type { AuthService, AuthRequest } from './types.ts'
import { canonical, signIdentity, type Identity } from '../device/session.ts'
import { toBase64Url } from '../device/crypto.ts'
import { normalizeServerUrls, serverUrls } from '../server-urls.ts'
import { STORAGE_PROTOCOL } from '../protocols.ts'

export const serviceOrigins = {
  navigation: serverUrls.api,
  storage: serverUrls.storage,
}
export function serviceUrl(service: AuthService, path: string, method: string, storageOrigin?: string) {
  if (!Object.hasOwn(serviceOrigins, service)) throw new Error('Unsupported service')
  if (!path.startsWith('/') || path.startsWith('//') || /[\\#\s]/.test(path)) throw new Error('Invalid service path')
  if (storageOrigin !== undefined && service !== 'storage') throw new Error('Only storage accepts a device server')
  if (service === 'storage' && !serviceOrigins.storage) throw new Error('Storage is disabled. Use Bluetooth to access the device.')
  const origin = storageOrigin === undefined ? serviceOrigins[service] : normalizeServerUrls({ api: '', storage: storageOrigin }).storage
  if (!origin) throw new Error('Storage is disabled. Use Bluetooth to access the device.')
  const url = new URL(path, origin)
  if (url.origin !== new URL(origin).origin) throw new Error('Invalid service origin')
  const valid = service === 'navigation' ? method === 'GET' && url.pathname.startsWith('/v1/nav/') : ['GET', 'POST', 'PUT', 'DELETE'].includes(method) && url.pathname.startsWith('/v1/')
  if (!valid) throw new Error('Unsupported authenticated operation')
  return url
}

export async function webAuthorization(identity: Identity, service: AuthService, path: string, options: AuthRequest) {
  if (service === 'navigation') throw new Error('Navigation requires a device-signed request')
  const method = options.method ?? 'GET'
  serviceUrl(service, path, method, options.storageOrigin)
  const proof = {
    v: STORAGE_PROTOCOL,
    scope: 'asius-storage-request-pq-v1',
    identity: identity.publicKey,
    signingKey: identity.signingPublicKey,
    method,
    path,
    bodyHash: toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(options.body ?? '')))),
    timestamp: Math.floor(Date.now() / 1000),
  }
  const signature = toBase64Url(await signIdentity(identity, new TextEncoder().encode(canonical(proof))))
  return `Data ${toBase64Url(new TextEncoder().encode(canonical({ ...proof, signature })))}`
}
