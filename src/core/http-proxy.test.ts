import { expect, test } from 'bun:test'
import { randomBytes, createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { HttpProxy, isValidProxyUrl } from './http-proxy.ts'

const id = 'a'.repeat(32)
const lease = 'b'.repeat(32)
const defaultUrl = 'https://api.asius.ai/v1/nav/directions?from=24,59&to=25,60&alternatives=true'
async function until(condition: () => boolean) {
  for (let count = 0; count < 200 && !condition(); count++) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(condition()).toBe(true)
}

function setup(
  options: {
    url?: string
    method?: string
    headers?: Record<string, string>
    body?: string
    response?: () => Promise<Response>
    badAck?: boolean
  } = {},
) {
  const data = { routes: [], padding: randomBytes(16000).toString('base64') }
  const calls: { method: string; params: any }[] = []
  const fetches: { url: string; init?: RequestInit }[] = []
  const parts: Buffer[] = []
  let complete = false
  const proxy = new HttpProxy(
    {
      async callMethod(peer, method, params: any) {
        expect(peer).toBe('device')
        calls.push({ method, params })
        if (method === 'claimHttpRequest') {
          return {
            accepted: true,
            lease,
            method: options.method ?? 'GET',
            url: options.url ?? defaultUrl,
            headers: options.headers ?? { Authorization: 'Asius deviceproof' },
            ...(options.body !== undefined ? { body: options.body } : {}),
          }
        }
        expect(method).toBe('sendHttpResponse')
        expect(params.requestId).toBe(id)
        expect(params.lease).toBe(lease)
        if (params.cancel) return { cancelled: true }
        const part = Buffer.from(params.chunk, 'base64')
        expect(part.length).toBeLessThanOrEqual(3072)
        expect(params.offset).toBe(Buffer.concat(parts).length)
        parts.push(part)
        const packed = Buffer.concat(parts)
        complete = packed.length === params.total
        if (complete) expect(createHash('sha256').update(packed).digest('hex')).toBe(params.digest)
        return { nextOffset: packed.length + (options.badAck ? 1 : 0), done: complete }
      },
    },
    (async (requested: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      expect(init?.credentials).toBe('omit')
      fetches.push({ url: String(requested), init })
      return options.response ? options.response() : Response.json(data)
    }) as typeof fetch,
  )
  return { proxy, calls, fetches, parts, data, complete: () => complete }
}

test('forwards one device request in bounded compressed chunks despite repeated live state', async () => {
  const f = setup()
  for (let i = 0; i < 20; i++) f.proxy.update('device', [id])
  await until(f.complete)
  expect(f.fetches.map((item) => item.url)).toEqual([defaultUrl])
  expect(f.fetches[0].init?.method).toBe('GET')
  expect(f.fetches[0].init?.headers).toEqual({ Authorization: 'Asius deviceproof' })
  expect(f.calls.filter((call) => call.method === 'claimHttpRequest')).toHaveLength(1)
  expect(f.parts.length).toBeGreaterThan(1)
  expect(JSON.parse(gunzipSync(Buffer.concat(f.parts)).toString())).toEqual(f.data)
})

test('forwards arbitrary HTTPS POST requests with decoded base64 body', async () => {
  const payload = JSON.stringify({ hello: 'world' })
  const f = setup({
    method: 'POST',
    url: 'https://example.com/api/v2/echo',
    headers: { 'Content-Type': 'application/json' },
    body: Buffer.from(payload).toString('base64'),
  })
  f.proxy.update('device', [id])
  await until(f.complete)
  expect(f.fetches).toHaveLength(1)
  expect(f.fetches[0].url).toBe('https://example.com/api/v2/echo')
  expect(f.fetches[0].init?.method).toBe('POST')
  expect(Buffer.from(f.fetches[0].init?.body as Uint8Array).toString()).toBe(payload)
})

test('network failure cancels the claim for another app', async () => {
  const f = setup({
    response: async () => {
      throw new Error('Offline')
    },
  })
  f.proxy.update('device', [id])
  await until(() => f.calls.some((call) => call.method === 'sendHttpResponse' && call.params.cancel === true))
  expect(f.parts).toHaveLength(0)
})

test('oversized responses and wrong chunk acknowledgements cancel the transfer', async () => {
  for (const options of [{ response: async () => new Response('{}', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }) }, { badAck: true }]) {
    const f = setup(options)
    f.proxy.update('device', [id])
    await until(() => f.calls.some((call) => call.method === 'sendHttpResponse' && call.params.cancel === true))
    expect(f.parts.length).toBeLessThanOrEqual(1)
  }
})

test('non-HTTPS URLs cannot be forwarded', async () => {
  for (const invalid of ['http://example.com/', 'file:///etc/passwd', '/v1/nav/search?q=a', 'not-a-url']) {
    expect(isValidProxyUrl(invalid)).toBe(false)
    const f = setup({ url: invalid })
    f.proxy.update('device', [id])
    await until(() => f.calls.length > 0)
    expect(f.fetches).toHaveLength(0)
  }
})
