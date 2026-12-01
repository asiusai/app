import { expect, test } from 'bun:test'
import type { AppClient } from './app-client'
import { getIceServers, VideoPreparationError } from './turn'
import { OPENPILOT_METHODS } from './openpilot-methods'

const iceServers = [{ urls: 'turn:turn.example:3478', username: 'user', credential: 'temporary' }]
const fixture = (reply: unknown) => {
  const calls: unknown[][] = []
  const client = {
    callMethod: async (...args: unknown[]) => {
      calls.push(args)
      return reply
    },
  } as unknown as AppClient
  return { client, calls }
}

test('asks each device to prepare every new stream without direct API access or app-global caching', async () => {
  const { client, calls } = fixture({ mode: 'internet', iceServers, expiresAt: Date.now() + 3600000 })
  expect(await getIceServers(client, 'first')).toEqual(iceServers)
  await getIceServers(client, 'second')
  await getIceServers(client, 'first')
  expect(calls).toEqual([
    ['first', 'prepareLive', { phoneOnline: true }, 12000],
    ['second', 'prepareLive', { phoneOnline: true }, 12000],
    ['first', 'prepareLive', { phoneOnline: true }, 12000],
  ])
})

test('service errors, malformed replies and expired credentials do not silently fall back to STUN', async () => {
  for (const response of [{ mode: 'unavailable', error: 'Enable Asius services' }, { mode: 'localWifi' }, {}, { mode: 'internet', iceServers, expiresAt: 0 }]) {
    await expect(getIceServers(fixture(response).client, 'device')).rejects.toBeInstanceOf(VideoPreparationError)
  }
  const client = { callMethod: async () => OPENPILOT_METHODS.prepareLive.result.parse({}) } as unknown as AppClient
  await expect(getIceServers(client, 'device')).rejects.toBeInstanceOf(VideoPreparationError)
})
