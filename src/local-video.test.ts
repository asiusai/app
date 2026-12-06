import { expect, test } from 'bun:test'
import type { AppClient } from './app-client.ts'
import { LocalVideoConnection } from './local-video.ts'

const details = { ssid: 'Asius-Live-test', password: 'test-password-only', lease: 'a'.repeat(48), address: '192.168.43.1' }
const request = { sdp: 'offer', cameras: ['road' as const], bridge_services_out: [], inCar: true, privateLive: 'h264' as const }

function setup() {
  const calls: [string, unknown][] = []
  const joins: unknown[] = []
  const leaves: unknown[] = []
  const client = {
    callMethod: async (_device: string, method: string, params: unknown) => {
      calls.push([method, params])
      if (method === 'startLocalVideo') return details
      if (method === 'startLocalStream') return { sdp: 'answer 192.168.43.1', type: 'answer', liveKeys: 'keys' }
      return { success: 1 }
    },
  } as unknown as AppClient
  const link = new LocalVideoConnection(client, 'device', {
    connect: async (options) => {
      joins.push(options)
      return { address: '192.168.43.10' }
    },
    disconnect: async (options) => {
      leaves.push(options)
    },
    routeAnswer: async ({ session, sdp }) => {
      expect(session).toBe(details.lease)
      return { sdp: sdp.replace('192.168.43.1', '127.0.0.1') }
    },
  })
  return { calls, joins, leaves, link }
}

test('device Wi-Fi joins once, signals over the device session, routes the answer, and releases both resources', async () => {
  const { calls, joins, leaves, link } = setup()
  await Promise.all([link.connect(), link.connect()])
  await link.connect()
  expect(joins).toEqual([{ ssid: details.ssid, password: details.password, session: details.lease }])
  const answer = await link.startStream(request)
  expect(answer).toEqual({ type: 'answer', sdp: 'answer 127.0.0.1', liveKeys: 'keys' })
  expect(calls[1]).toEqual(['startLocalStream', { lease: details.lease, ...request }])
  await link.release()
  expect(link.released).toBe(true)
  expect(leaves).toEqual([{ session: details.lease }])
  expect(calls.at(-1)).toEqual(['stopLocalVideo', { lease: details.lease }])
  await expect(link.startStream(request)).rejects.toThrow('Device Wi-Fi closed')
})

test('a declined Wi-Fi join stops the device hotspot', async () => {
  const { calls, link } = setup()
  const callMethod = async (_device: string, method: string, params: unknown) => {
    calls.push([method, params])
    return method === 'startLocalVideo' ? details : { success: 1 }
  }
  const failing = new LocalVideoConnection({ callMethod } as unknown as AppClient, 'device', {
    connect: async () => {
      throw new Error('Wi-Fi request declined')
    },
    disconnect: async () => {},
    routeAnswer: async ({ sdp }) => ({ sdp }),
  })
  await expect(failing.connect()).rejects.toThrow('Wi-Fi request declined')
  expect(failing.released).toBe(true)
  expect(calls.map(([method]) => method)).toEqual(['startLocalVideo', 'stopLocalVideo'])
  expect(link.released).toBe(false)
})

test('a failed hotspot start releases the connection so a retry starts a new one', async () => {
  const joins: unknown[] = []
  const callMethod = async (_device: string, method: string) => {
    if (method === 'startLocalVideo') throw new Error('Another app is using local video Wi-Fi')
    return { success: 1 }
  }
  const failing = new LocalVideoConnection({ callMethod } as unknown as AppClient, 'device', {
    connect: async (options) => {
      joins.push(options)
      return { address: '192.168.43.10' }
    },
    disconnect: async () => {},
    routeAnswer: async ({ sdp }) => ({ sdp }),
  })
  await expect(failing.connect()).rejects.toThrow('Another app is using local video Wi-Fi')
  expect(failing.released).toBe(true)
  expect(joins).toEqual([])
})
