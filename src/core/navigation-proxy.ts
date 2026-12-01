import { z } from 'zod'
import type { AppClient } from '../app-client.ts'
import { serviceUrl } from './auth-request.ts'

const maximumBytes = 8 * 1024 * 1024
const requestId = /^[a-f0-9]{32}$/
export const navigationProxyPath = /^\/v1\/nav\/(?:search\/searchbox\/v1\/(?:suggest|retrieve\/[a-zA-Z0-9._%=-]{1,512})|directions\/v5\/mapbox\/driving-traffic\/[-0-9.,;]+)\?[^\s#\\]*$/
const Claim = z.object({
  accepted: z.boolean(),
  lease: z.string().regex(requestId).optional(),
  path: z.string().max(4096).regex(navigationProxyPath).optional(),
  authorization: z
    .string()
    .max(16384)
    .regex(/^Bearer [A-Za-z0-9_.-]+$/)
    .optional(),
})

async function boundedBody(response: Response) {
  if (Number(response.headers.get('content-length')) > maximumBytes || !response.body) throw new Error('Invalid navigation response')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maximumBytes) throw new Error('Navigation response is too large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  const data = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.length
  }
  return data
}

/** Runs in the session, independent of the visible page. Native sessions have their own implementation. */
export class NavigationProxy {
  private attempts = new Map<string, number>()
  private running = new Set<string>()
  constructor(
    private client: Pick<AppClient, 'callMethod'>,
    private request: typeof fetch = fetch,
  ) {}

  update(peer: string, requests: unknown) {
    if (!Array.isArray(requests)) return
    const now = performance.now()
    for (const [key, until] of this.attempts) if (until < now) this.attempts.delete(key)
    for (const id of requests.slice(0, 4)) {
      const key = `${peer}:${id}`
      if (typeof id !== 'string' || !requestId.test(id) || this.running.has(key) || this.attempts.has(key) || this.running.size >= 4 || this.attempts.size >= 128) continue
      this.running.add(key)
      this.attempts.set(key, now + 100_000)
      void this.forward(peer, id)
        .catch(() => this.attempts.set(key, performance.now() + 10_000))
        .finally(() => this.running.delete(key))
    }
  }

  private async forward(peer: string, requestId: string) {
    const claim = Claim.parse(await this.client.callMethod(peer, 'claimNavigationRequest', { requestId }))
    if (!claim.accepted || !claim.lease || !claim.path || !claim.authorization) throw new Error('Invalid navigation claim')
    const { lease, path, authorization } = claim
    let complete = false
    try {
      const response = await this.request(serviceUrl('navigation', path, 'GET'), { headers: { authorization }, signal: AbortSignal.timeout(20_000), redirect: 'error', credentials: 'omit' })
      const data = await boundedBody(response)
      const packed = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
      if (packed.length > maximumBytes) throw new Error('Navigation response is too large')
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', packed)), (value) => value.toString(16).padStart(2, '0')).join('')
      for (let offset = 0; offset < packed.length; offset += 3072) {
        const part = packed.subarray(offset, offset + 3072)
        const reply = z.object({ nextOffset: z.number(), done: z.boolean() }).parse(
          await this.client.callMethod(peer, 'writeNavigationResponse', {
            requestId,
            lease,
            status: response.status,
            total: packed.length,
            digest,
            offset,
            chunk: btoa(String.fromCharCode(...part)),
          }),
        )
        if (reply.nextOffset !== offset + part.length || reply.done !== (reply.nextOffset === packed.length)) throw new Error('Invalid navigation transfer')
      }
      complete = true
    } finally {
      if (!complete) await this.client.callMethod(peer, 'releaseNavigationRequest', { requestId, lease }).catch(() => {})
    }
  }
}
