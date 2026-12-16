import { z } from 'zod'
import type { AppClient } from '../app-client.ts'

const maximumBytes = 8 * 1024 * 1024
const requestId = /^[a-f0-9]{32}$/
const ProxyMethod = z.enum(['GET', 'POST', 'PUT', 'DELETE'])

export function isValidProxyUrl(value: string): boolean {
  if (value.length > 4096) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

const Claim = z.object({
  accepted: z.boolean(),
  lease: z.string().regex(requestId).optional(),
  method: ProxyMethod.optional(),
  url: z.string().max(4096).refine(isValidProxyUrl).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
})

async function boundedBody(response: Response) {
  if (Number(response.headers.get('content-length')) > maximumBytes) throw new Error('Proxy response is too large')
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maximumBytes) throw new Error('Proxy response is too large')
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

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Runs in the session, independent of the visible page. Native sessions have their own implementation. */
export class HttpProxy {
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
    const claim = Claim.parse(await this.client.callMethod(peer, 'claimHttpRequest', { requestId }))
    if (!claim.accepted || !claim.lease || !claim.method || !claim.url) throw new Error('Invalid proxy claim')
    const { lease, method, url, headers, body } = claim
    let complete = false
    try {
      const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
        credentials: 'omit',
      }
      if (body !== undefined) init.body = decodeBase64(body)
      const response = await this.request(url, init)
      const data = await boundedBody(response)
      const packed = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
      if (packed.length > maximumBytes) throw new Error('Proxy response is too large')
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', packed)), (value) => value.toString(16).padStart(2, '0')).join('')
      for (let offset = 0; offset < packed.length; offset += 3072) {
        const part = packed.subarray(offset, offset + 3072)
        const reply = z.object({ nextOffset: z.number(), done: z.boolean() }).parse(
          await this.client.callMethod(peer, 'sendHttpResponse', {
            requestId,
            lease,
            status: response.status,
            total: packed.length,
            digest,
            offset,
            chunk: btoa(String.fromCharCode(...part)),
          }),
        )
        if (reply.nextOffset !== offset + part.length || reply.done !== (reply.nextOffset === packed.length)) throw new Error('Invalid proxy transfer')
      }
      complete = true
    } finally {
      if (!complete) await this.client.callMethod(peer, 'sendHttpResponse', { requestId, lease, cancel: true }).catch(() => {})
    }
  }
}
