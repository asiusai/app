import { expect, test } from 'bun:test'
import { randomBytes, createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { NavigationProxy, navigationProxyPath } from './navigation-proxy.ts'

const id = 'a'.repeat(32)
const lease = 'b'.repeat(32)
const path = '/v1/nav/directions/v5/mapbox/driving-traffic/24,59;25,60?steps=true&geometries=geojson'
async function until(condition: () => boolean) {
  for (let count = 0; count < 200 && !condition(); count++) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(condition()).toBe(true)
}

function setup(options: { path?: string; response?: () => Promise<Response>; badAck?: boolean } = {}) {
  const data = { routes: [], padding: randomBytes(16000).toString('base64') }
  const calls: { method: string; params: any }[] = []
  const fetches: string[] = []
  const parts: Buffer[] = []
  let complete = false
  const proxy = new NavigationProxy(
    {
      async callMethod(peer, method, params: any) {
        expect(peer).toBe('device')
        calls.push({ method, params })
        if (method === 'claimNavigationRequest') return { accepted: true, lease, path: options.path ?? path, authorization: 'Bearer device.proof.signature' }
        if (method === 'releaseNavigationRequest') return { released: true }
        expect(method).toBe('writeNavigationResponse')
        expect(params.requestId).toBe(id)
        expect(params.lease).toBe(lease)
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
      const url = new URL(String(requested))
      expect(url.origin).toBe('https://api.asius.ai')
      expect(init?.headers).toEqual({ authorization: 'Bearer device.proof.signature' })
      expect(init?.redirect).toBe('error')
      fetches.push(url.pathname + url.search)
      return options.response ? options.response() : Response.json(data)
    }) as typeof fetch,
  )
  return { proxy, calls, fetches, parts, data, complete: () => complete }
}

test('forwards one device request in bounded compressed chunks despite repeated live state', async () => {
  const f = setup()
  for (let i = 0; i < 20; i++) f.proxy.update('device', [id])
  await until(f.complete)
  expect(f.fetches).toEqual([path])
  expect(f.calls.filter((call) => call.method === 'claimNavigationRequest')).toHaveLength(1)
  expect(f.parts.length).toBeGreaterThan(1)
  expect(JSON.parse(gunzipSync(Buffer.concat(f.parts)).toString())).toEqual(f.data)
  expect(f.calls.some((call) => call.method === 'setNavDestination')).toBe(false)
})

test('network failure releases the claim for another app', async () => {
  const f = setup({
    response: async () => {
      throw new Error('Offline')
    },
  })
  f.proxy.update('device', [id])
  await until(() => f.calls.some((call) => call.method === 'releaseNavigationRequest'))
  expect(f.parts).toHaveLength(0)
})

test('oversized responses and wrong chunk acknowledgements stop the transfer', async () => {
  for (const options of [{ response: async () => new Response('{}', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }) }, { badAck: true }]) {
    const f = setup(options)
    f.proxy.update('device', [id])
    await until(() => f.calls.some((call) => call.method === 'releaseNavigationRequest'))
    expect(f.parts.length).toBeLessThanOrEqual(1)
  }
})

test('map tiles and arbitrary URLs cannot be forwarded', async () => {
  for (const invalid of ['https://example.com/', '//example.com/', '/v1/nav/maps/v4/roads/1/2/3.pbf?', '/v1/nav/../../storage?', `${path}#fragment`]) {
    expect(navigationProxyPath.test(invalid)).toBe(false)
    const f = setup({ path: invalid })
    f.proxy.update('device', [id])
    await until(() => f.calls.length > 0)
    expect(f.fetches).toHaveLength(0)
  }
})
