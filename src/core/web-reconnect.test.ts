import { afterEach, describe, expect, it, vi } from 'bun:test'
import { SecureSession, createIdentity } from '../device/session.ts'
import { WebAppClient } from './web-client.ts'

const active: WebAppClient[] = []
const globals = new Map<string, PropertyDescriptor | undefined>()
function replaceGlobal(name: string, value: unknown) {
  globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}
async function waitFor(check: () => void) {
  for (let i = 0; i < 200; i++) {
    try {
      check()
      return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  check()
}
afterEach(() => {
  for (const app of active.splice(0)) app.close()
  vi.restoreAllMocks()
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  globals.clear()
})

async function harness() {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const intervals = new Map<number, { run: () => void; every: number; next: number }>()
  let timerId = 0
  replaceGlobal('setInterval', (run: () => void, every: number) => {
    const id = ++timerId
    intervals.set(id, { run, every, next: now + every })
    return id
  })
  replaceGlobal('clearInterval', (id: number) => intervals.delete(id))
  const browser = new EventTarget()
  replaceGlobal('window', browser)
  const network = { onLine: true }
  replaceGlobal('navigator', network)
  const identity = await createIdentity()
  const device = new SecureSession(identity, 'web')
  const state = { online: true, authenticate: true, answer: true }
  const sockets: Socket[] = []
  const sessionIds: string[] = []
  const echoes: string[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    onmessage?: (event: { data: string }) => Promise<void>
    onclose?: () => void
    onerror?: () => void
    sequence = 0
    delivery = Promise.resolve()
    constructor() {
      sockets.push(this)
      queueMicrotask(() => void this.message({ type: 'challenge', challenge: 'test' }))
    }
    message(body: unknown) {
      return this.onmessage?.({ data: JSON.stringify(body) })
    }
    async deliver(body: unknown) {
      const wire = await device.encrypt(app.publicKey, JSON.stringify(body))
      await this.message({ type: 'peer', from: identity.publicKey, to: app.publicKey, payload: JSON.stringify(wire) })
    }
    send(text: string) {
      const message = JSON.parse(text)
      if (message.type === 'authenticate') {
        if (state.authenticate) queueMicrotask(() => void this.message({ type: 'ready' }))
        return
      }
      if (!state.online) return
      this.delivery = this.delivery.then(async () => {
        let result: Awaited<ReturnType<SecureSession['receive']>>
        try {
          result = await device.receive(JSON.parse(message.payload))
        } catch {
          return // A restarted device rejects traffic from the retired session.
        }
        if (result.reply) await this.message({ type: 'peer', from: identity.publicKey, to: app.publicKey, payload: JSON.stringify(result.reply) })
        if (result.text) {
          const body = JSON.parse(result.text)
          if (body.name === 'session') {
            sessionIds.push(JSON.parse(message.payload).sid)
            await this.deliver({ type: 'event', name: 'deviceStatus', payload: {} })
          } else if (body.method === 'echo') {
            echoes.push(body.params.message)
            if (state.answer) await this.deliver({ jsonrpc: '2.0', id: body.id, result: body.params.message })
          }
        }
      })
    }
    close() {
      this.readyState = 3
      // Model a dead connection that never dispatches a close event.
    }
  }
  replaceGlobal('WebSocket', Socket)
  const app = await WebAppClient.fromRandomKeys()
  active.push(app)
  app.peers[identity.publicKey] = { publicKey: identity.publicKey }
  const callMethod = app.callMethod
  // Clock synchronization is independent of connection recovery.
  app.callMethod = async () => ({ challenge: 'clock' })
  const activity = vi.fn()
  app.onpeeractivity = activity
  const options = { peer: identity.publicKey, active: true, pairing: false, bluetoothDevices: {}, relay: 'wss://test.invalid' }
  const advance = async (milliseconds: number) => {
    // Browser timers run after the preceding promise callbacks finish.
    await new Promise<void>((resolve) => setImmediate(resolve))
    now += milliseconds
    for (const timer of intervals.values()) {
      if (timer.next > now) continue
      timer.next += (Math.floor((now - timer.next) / timer.every) + 1) * timer.every
      timer.run()
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const ready = async (count: number) => {
    await waitFor(() => expect(sessionIds).toHaveLength(count))
    await sockets.at(-1)!.delivery
    expect(app.transportConnected('web')).toBe(true)
  }
  return { app, device, sockets, sessionIds, echoes, state, activity, network, browser, options, advance, ready, callMethod }
}

describe('automatic internet recovery', () => {
  it('reports the existing QR pairing room when selecting the newly authorized device', async () => {
    const h = await harness()
    await h.app.connect(h.options.relay)
    await h.app.openRelayRoom(h.options.peer, 'ab'.repeat(32))
    const transport = vi.fn()
    h.app.ontransportchange = transport
    h.app.configure(h.options)
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ kind: 'web', peer: h.options.peer, connected: true, connecting: false }))
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].readyState).toBe(1)
  })
  it('replaces a silently stalled OPEN socket and establishes fresh device keys without a reload', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    const identity = h.app.publicKey
    const peers = h.app.exportState().peers
    h.device.clear() // Device reconnects to the relay and loses its old encrypted session.
    await h.advance(5000)
    expect(h.sockets).toHaveLength(1)
    await h.advance(3000)
    await h.ready(2)
    expect(h.sockets[0].readyState).toBe(3)
    expect(h.sessionIds[1]).not.toBe(h.sessionIds[0])
    expect(h.activity).toHaveBeenCalledTimes(2)
    expect(h.app.publicKey).toBe(identity)
    expect(h.app.exportState().peers).toEqual(peers)
  })

  it('keeps a healthy connection open through hours of authenticated device traffic', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    for (let i = 0; i < 1800; i++) {
      await h.advance(4000)
      await h.sockets[0].deliver({ type: 'event', name: 'deviceStatus', payload: {} })
    }
    expect(h.sockets).toHaveLength(1)
    expect(h.app.transportConnected('web')).toBe(true)
    expect(h.echoes).toEqual([])
  })

  it('does not mistake Bluetooth activity for internet recovery and keeps retrying an offline device', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    h.state.online = false
    for (let i = 0; i < 3; i++) {
      h.app.onpeeractivity?.('bluetooth', h.options.peer)
      await h.advance(5000)
      await h.advance(3000)
      await waitFor(() => expect(h.app.transportConnected('web')).toBe(true))
    }
    expect(h.sockets).toHaveLength(4)
    h.state.online = true
    await h.advance(5000)
    expect(h.sockets).toHaveLength(4)
    await h.advance(3000)
    await h.ready(2)
  })

  it('sends one encrypted internet echo after five seconds and reconnects only after three more seconds', async () => {
    const h = await harness()
    const bluetoothMessages: string[] = []
    const ble = await h.app.createBluetooth(() => ({
      connected: true,
      peer: h.options.peer,
      pick: async () => ({ publicKey: h.options.peer }),
      reconnect: async () => ({ publicKey: h.options.peer }),
      send: async (message) => {
        bluetoothMessages.push(message)
        return true
      },
      close: () => {},
    }))
    h.app.attachTransport(ble)
    // Keep Bluetooth encrypted sends out of this internet-only fixture.
    ble.sendText = async (_peer, message) => {
      bluetoothMessages.push(message)
      return true
    }
    h.app.configure(h.options)
    await h.ready(1)
    h.state.answer = false
    await h.advance(4999)
    expect(h.echoes).toEqual([])
    await h.advance(1)
    await waitFor(() => expect(h.echoes).toHaveLength(1))
    for (let i = 0; i < 3; i++) h.app.configure(h.options)
    ble.onactivity?.(h.options.peer)
    await h.advance(2999)
    expect(h.sockets).toHaveLength(1)
    expect(h.echoes).toHaveLength(1)
    expect(bluetoothMessages.some((text) => JSON.parse(text).method === 'echo')).toBe(false)
    await h.advance(1)
    await h.ready(2)
    expect(h.app.transportConnected('bluetooth', h.options.peer)).toBe(true)
  })

  it('keeps the socket when the encrypted echo succeeds without regular status updates', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    await h.advance(5000)
    await waitFor(() => expect(h.echoes).toHaveLength(1))
    await h.sockets[0].delivery
    await h.advance(3000)
    expect(h.sockets).toHaveLength(1)
    expect(h.echoes).toHaveLength(1)
    await h.advance(2000)
    await waitFor(() => expect(h.echoes).toHaveLength(2))
    await h.sockets[0].delivery
    expect(h.sockets).toHaveLength(1)
  })

  it('cancels a failed echo when fresh authenticated device status returns', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    h.state.answer = false
    await h.advance(5000)
    await waitFor(() => expect(h.echoes).toHaveLength(1))
    await h.advance(2000)
    await h.sockets[0].deliver({ type: 'event', name: 'deviceStatus', payload: {} })
    await h.advance(2000)
    expect(h.sockets).toHaveLength(1)
    expect(h.echoes).toHaveLength(1)
  })

  it.each(['hidden', 'pairing', 'selection', 'closed'] as const)('cancels an outstanding check when %s', async (change) => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    h.state.answer = false
    await h.advance(5000)
    await waitFor(() => expect(h.echoes).toHaveLength(1))
    if (change === 'closed') h.app.close()
    else h.app.configure({ ...h.options, active: change !== 'hidden', pairing: change === 'pairing', peer: change === 'selection' ? '' : h.options.peer })
    await h.advance(3000)
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].readyState).toBe(change === 'closed' || change === 'selection' ? 3 : 1)
  })

  it('counts authenticated RPC replies as activity and rejects pending calls when the socket closes', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    for (let i = 0; i < 4; i++) {
      await h.advance(4000)
      expect(await h.callMethod(h.options.peer, 'echo', { message: 'alive' })).toBe('alive')
    }
    expect(h.sockets).toHaveLength(1)
    h.state.answer = false
    const pending = h.callMethod(h.options.peer, 'echo', { message: 'pending' }).catch((error) => error)
    h.sockets[0].readyState = 3
    h.sockets[0].onclose?.()
    expect(h.app.transportConnected('web')).toBe(false)
    expect(await pending).toEqual(new Error('Device client closed'))
    await h.advance(5000)
    await h.ready(2)
    h.state.answer = true
    expect(await h.callMethod(h.options.peer, 'echo', { message: 'recovered' })).toBe('recovered')
  })

  it('does not treat relay errors as device activity or interrupt pairing with the recovery check', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    h.app.configure({ ...h.options, pairing: true })
    await h.advance(60_000)
    expect(h.sockets).toHaveLength(1)
    h.state.answer = false
    h.app.configure(h.options)
    await h.advance(2000)
    await h.sockets[0].message({ type: 'error', error: 'recipient is not connected' })
    await h.advance(1000)
    await h.ready(2)
  })

  it('recovers on foreground resume and network return, then stops retries when closed', async () => {
    const h = await harness()
    h.app.configure(h.options)
    await h.ready(1)
    h.app.configure({ ...h.options, active: false })
    await h.advance(60_000)
    expect(h.sockets).toHaveLength(1)
    h.network.onLine = false
    h.state.online = false
    h.app.configure(h.options)
    await h.advance(3000)
    await h.advance(60_000)
    expect(h.sockets).toHaveLength(1)
    h.network.onLine = true
    h.state.online = true
    h.browser.dispatchEvent(new Event('online'))
    await h.ready(2)
    h.app.close()
    h.browser.dispatchEvent(new Event('online'))
    await h.advance(60_000)
    expect(h.sockets).toHaveLength(2)
  })

  it('requires relay authentication and releases cancelled connection attempts without a close event', async () => {
    const h = await harness()
    h.state.authenticate = false
    h.app.configure(h.options)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.app.transportConnected('web')).toBe(false)
    await h.advance(10_000)
    expect(h.sockets).toHaveLength(1)
    h.app.close('web')
    h.state.authenticate = true
    await h.advance(5000)
    await h.ready(1)
    expect(h.sockets).toHaveLength(2)
    // Delayed events from the retired socket cannot close its replacement.
    h.sockets[0].onclose?.()
    h.sockets[0].onerror?.()
    await h.sockets[0].message({ type: 'ready' })
    expect(h.app.transportConnected('web')).toBe(true)
  })
})
