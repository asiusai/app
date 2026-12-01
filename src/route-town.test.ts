import { afterEach, expect, spyOn, test } from 'bun:test'
import type { AppClient } from './app-client.ts'
import { townAt } from './route-town.tsx'

afterEach(() => {
  fetchMock?.mockRestore()
})
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined
const setup = () => {
  fetchMock?.mockRestore()
  fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ features: [{ properties: { name: 'Tartu' } }] })) as typeof fetch)
  const authenticatedRequest = fetchMock
  return { client: { authenticatedRequest } as unknown as AppClient, authenticatedRequest }
}

test('town lookups use rounded coordinates, public Mapbox requests, and session reuse', async () => {
  const { client, authenticatedRequest } = setup()
  expect(await townAt(client, 58.377, 26.729)).toBe('Tartu')
  expect(await townAt(client, 58.379, 26.731)).toBe('Tartu')
  expect(authenticatedRequest).toHaveBeenCalledTimes(1)
  const [url, options] = authenticatedRequest.mock.calls[0]
  expect(String(url)).toStartWith('https://api.mapbox.com/search/searchbox/v1/reverse?latitude=58.38&longitude=26.73&types=place&limit=1&access_token=')
  expect(options?.headers).toBeUndefined()
  const nextSession = setup()
  await townAt(nextSession.client, 58.377, 26.729)
  expect(nextSession.authenticatedRequest).toHaveBeenCalledTimes(1)
})

test('malformed place names stay hidden and failed lookups can retry', async () => {
  const { client, authenticatedRequest } = setup()
  authenticatedRequest.mockImplementationOnce((async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ features: [{ properties: { name: 42 } }] })) as typeof fetch)
  expect(await townAt(client, 58.377, 26.729)).toBe('')
  expect(await townAt(client, 58.377, 26.729)).toBe('Tartu')
  expect(authenticatedRequest).toHaveBeenCalledTimes(2)
})
