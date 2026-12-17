import type { AuthService, AuthRequest } from './types.ts'
import { signRequest, type RequestSigner } from '@asiusai/api/schema'
import { signIdentity, type Identity } from '../device/session.ts'
import { normalizeServerUrls, serverUrls } from '../server-urls.ts'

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
  const rawPathname = path.split('?', 1)[0]
  const hasDotSegment = rawPathname.split('/').some((segment) => {
    if (segment === '.' || segment === '..') return true
    try {
      const decoded = decodeURIComponent(segment)
      return decoded === '.' || decoded === '..'
    } catch {
      return true
    }
  })
  if (hasDotSegment || `${url.pathname}${url.search}` !== path) throw new Error('Noncanonical service path')
  const valid = service === 'navigation' ? method === 'GET' && url.pathname.startsWith('/v1/nav/') : ['GET', 'POST', 'PUT', 'DELETE'].includes(method) && url.pathname.startsWith('/v1/')
  if (!valid) throw new Error('Unsupported authenticated operation')
  return url
}

/** Signs one storage request with the app identity (Asius request signature, API schema/request-proof.ts). */
export async function webAuthorization(identity: Identity, service: AuthService, path: string, options: AuthRequest) {
  if (service === 'navigation') throw new Error('Navigation requires a device-signed request')
  const method = options.method ?? 'GET'
  const url = serviceUrl(service, path, method, options.storageOrigin)
  return signRequest(requestSigner(identity), { aud: url.origin, method, path, body: options.body ?? '' })
}

export const requestSigner = (identity: Identity): RequestSigner => ({ identity: identity.publicKey, signingKey: identity.signingPublicKey, sign: (message) => signIdentity(identity, message) })
