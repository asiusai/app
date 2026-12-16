import { signIdentityToken } from './device/session.ts'
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { WebAppClient as AppClient } from './core/web-client.ts'
import { AccessShareSession, accessShareUrl, parseAccessShareUrl, approveScreenPairing, createScreenPairingRequest, pairingTokenFromUrl, parseScreenPairingUrl, SCREEN_PAIRING_EVENT, SCREEN_PAIRING_SECONDS, ScreenPairingSession, screenPairingUrl } from './screen-pairing.ts'

const eventually = async (assertion: () => void) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      assertion()
      return
    } catch (error) {
      if (attempt === 99) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
  mock.restore()
})

const setup = async () => {
  const [phone, screen, device] = await Promise.all([AppClient.fromRandomKeys(), AppClient.fromRandomKeys(), AppClient.fromRandomKeys()])
  const all = new Map([phone, screen, device].map((client) => [client.publicKey, client]))
  for (const client of all.values()) {
    cleanup.push(() => client.close())
    client.transportConnected = () => true
    client.openRelayRoom = mock(async () => {})
    client.closeRelayRoom = mock(() => {})
    client.relay.sendText = async (to, text) => {
      all.get(to)?.relay.onmessage?.(text, client.publicKey)
      return all.has(to)
    }
    // Clock sync is independent of this pairing protocol.
    client.callMethod = mock(async () => undefined)
  }
  phone.peers[device.publicKey] = { publicKey: device.publicKey }
  device.peers[phone.publicKey] = { publicKey: phone.publicKey }
  const url = `https://app.asius.ai/pair#token=${await signIdentityToken(device.identity, { type: 'pair', to: device.publicKey, jti: crypto.randomUUID() }, 300)}`
  // Simulate the device's invitation handler. Apps cannot authorize other apps.
  device.relay.onmessage = (text, from) => {
    const body = JSON.parse(text)
    if (body.type !== 'pair-request' || body.publicKey !== from || body.pairToken !== pairingTokenFromUrl(url)) return
    device.peers[from] = { publicKey: from }
    all.get(from)?.relay.onmessage?.(JSON.stringify({ type: 'pair-response', publicKey: device.publicKey }), device.publicKey)
  }
  phone.callMethod = mock(async (_to, method) => {
    if (method === 'getPairingUrl') return url
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const onPaired = mock()
  const onState = mock()
  const session = new ScreenPairingSession(screen, onState, onPaired)
  cleanup.push(() => session.close())
  const send = (requestId = session.request.requestId, pairingUrl = url, target = device.publicKey) => phone.sendEvent(screen.publicKey, SCREEN_PAIRING_EVENT, { phase: 'offer', requestId, device: target, pairingUrl }, 'web')
  return { phone, screen, device, url, session, onPaired, onState, send }
}

describe('screen pairing with the existing device invitation', () => {
  it('uses only getPairingUrl and the normal pair request without sharing identities or pairing the two apps', async () => {
    const { phone, screen, device, session, onPaired } = await setup()
    const identity = screen.publicKey
    const phonePeers = Object.keys(phone.peers)
    await approveScreenPairing(phone, device.publicKey, session.request, 'read', new AbortController().signal)
    expect(phone.callMethod).toHaveBeenCalledTimes(1)
    expect(phone.callMethod).toHaveBeenCalledWith(device.publicKey, 'getPairingUrl', { role: 'read' }, 30_000)
    expect(onPaired).toHaveBeenCalledTimes(1)
    expect(Object.keys(screen.peers)).toEqual([device.publicKey])
    expect(device.peers[screen.publicKey]).toBeDefined()
    expect(Object.keys(phone.peers)).toEqual(phonePeers)
    expect(screen.publicKey).toBe(identity)
    expect(screen.publicKey).not.toBe(phone.publicKey)
  })

  it('ignores offers without the secret from the displayed QR and accepts the correct one once', async () => {
    const { screen, device, send, session, onPaired } = await setup()
    await send(createScreenPairingRequest(screen.publicKey).requestId)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(screen.peers[device.publicKey]).toBeUndefined()
    await send()
    await eventually(() => expect(onPaired).toHaveBeenCalledTimes(1))
    await send()
    expect(onPaired).toHaveBeenCalledTimes(1)
    session.close()
  })

  it('rejects an invalid invitation or one belonging to a different device', async () => {
    const { phone, screen, url, send, onState } = await setup()
    await send(undefined, 'https://app.asius.ai/pair#token=invalid')
    await eventually(() => expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' })))
    await new Promise((resolve) => setTimeout(resolve, 10))
    onState.mockClear()
    await send(undefined, url, phone.publicKey)
    await eventually(() => expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' })))
    expect(Object.keys(screen.peers)).toEqual([])
  })

  it('waits for the device and ignores its acknowledgement after cancellation', async () => {
    const { screen, device, session, send, onPaired } = await setup()
    screen.sendPairRequest = mock(async () => true)
    await send()
    await eventually(() => expect(screen.sendPairRequest).toHaveBeenCalledTimes(1))
    expect(Object.keys(screen.peers)).toEqual([])
    session.close()
    await Promise.resolve()
    screen.relay.onmessage?.(JSON.stringify({ type: 'pair-response', publicKey: device.publicKey }), device.publicKey)
    expect(screen.peers[device.publicKey]).toBeUndefined()
    expect(onPaired).not.toHaveBeenCalled()
  })

  it('expires using the local session timer and rejects a previously displayed QR', async () => {
    let expire!: () => void
    const originalTimer = globalThis.setTimeout
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms: number) => {
      if (ms === SCREEN_PAIRING_SECONDS * 1000) expire = callback
      return originalTimer(callback, ms)
    }) as typeof setTimeout)
    const { send, screen, session, onState } = await setup()
    expire()
    expect(onState).toHaveBeenLastCalledWith({ phase: 'expired' })
    await send()
    expect(Object.keys(screen.peers)).toEqual([])
    session.close()
  })

  it('does not expose a device invitation after the phone cancels while generating it', async () => {
    const { phone, screen, device, session, url } = await setup()
    let finish!: (url: string) => void
    phone.callMethod = mock(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve
        }),
    )
    phone.sendEvent = mock(async () => true)
    const controller = new AbortController()
    const result = approveScreenPairing(phone, device.publicKey, session.request, 'read', controller.signal)
    controller.abort()
    finish(url)
    await expect(result).rejects.toThrow('cancelled')
    expect(phone.sendEvent).not.toHaveBeenCalled()
    expect(Object.keys(screen.peers)).toEqual([])
  })

  it('reports an unreachable screen without claiming success', async () => {
    const originalTimer = globalThis.setTimeout
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms: number) => originalTimer(callback, ms === 30_000 ? 20 : ms)) as typeof setTimeout)
    const { phone, device, session } = await setup()
    phone.sendEvent = mock(async () => false)
    const result = approveScreenPairing(phone, device.publicKey, session.request, 'read', new AbortController().signal)
    const rejected = expect(result).rejects.toThrow('No confirmation')
    await rejected
    expect(phone.callMethod).toHaveBeenCalledTimes(1)
  })

  it('requires a paired app, refuses its own QR, and supports device access over Bluetooth', async () => {
    const { phone, device, session } = await setup()
    await expect(approveScreenPairing(phone, device.publicKey, createScreenPairingRequest(phone.publicKey), 'read', new AbortController().signal)).rejects.toThrow('own QR')
    expect(phone.callMethod).not.toHaveBeenCalled()
    phone.transportConnected = () => false
    await approveScreenPairing(phone, device.publicKey, session.request, 'read', new AbortController().signal)
    expect(phone.openRelayRoom).toHaveBeenCalledWith(session.request.publicKey, session.request.requestId, true)
    delete phone.peers[device.publicKey]
    await expect(approveScreenPairing(phone, device.publicKey, session.request, 'read', new AbortController().signal)).rejects.toThrow('paired')
  })

  it('encodes only the receiving public key and random session secret in a URL fragment', async () => {
    const { session } = await setup()
    const url = screenPairingUrl(session.request)
    expect(new URL(url).search).toBe('')
    expect(parseScreenPairingUrl(url)).toEqual(session.request)
    expect(parseScreenPairingUrl(url.replace('app.asius.ai', 'evil.example'))).toBeUndefined()
    expect(parseScreenPairingUrl(url.replace('https:', 'http:'))).toBeUndefined()
    expect(pairingTokenFromUrl('https://evil.example/pair#token=secret')).toBeUndefined()
    expect(pairingTokenFromUrl('https://app.asius.ai/pair?token=secret')).toBeUndefined()
    expect(parseScreenPairingUrl(url.replace('/approve', '/qr'))).toBeUndefined()
    expect(parseScreenPairingUrl(url.slice(0, -1))).toBeUndefined()
    expect(pairingTokenFromUrl(url)).toBeUndefined()
  })
})

it('an old screen session cannot close its replacement after an asynchronous open', async () => {
  const { screen } = await setup()
  let opened!: () => void
  screen.openRelayRoom = mock(
    () =>
      new Promise<void>((resolve) => {
        opened = resolve
      }),
  )
  const old = new ScreenPairingSession(screen, mock(), mock())
  const finishOldOpen = opened
  screen.openRelayRoom = mock(async () => {})
  const current = new ScreenPairingSession(screen, mock(), mock())
  cleanup.push(() => current.close())
  const closes = (screen.closeRelayRoom as ReturnType<typeof mock>).mock.calls.length
  finishOldOpen()
  await Promise.resolve()
  await Promise.resolve()
  old.close()
  expect((screen.closeRelayRoom as ReturnType<typeof mock>).mock.calls.length).toBe(closes)
})


describe('short access-sharing QR', () => {
  it('carries only a capability and pairs through the device once', async () => {
    const { phone, screen, device, session } = await setup()
    session.close()
    const ended = mock(), paired = mock(), state = mock()
    const share = new AccessShareSession(phone, device.publicKey, 'write', ended)
    cleanup.push(() => share.close())
    await share.ready
    const url = accessShareUrl(share.request)
    expect(url.length).toBeLessThan(200)
    expect(url).not.toContain('token=')
    expect(url).not.toContain('ML-DSA')
    expect(parseAccessShareUrl(url)).toEqual(share.request)
    const receiver = new ScreenPairingSession(screen, state, paired, share.request)
    cleanup.push(() => receiver.close())
    await eventually(() => expect(paired).toHaveBeenCalledTimes(1))
    expect(paired.mock.calls[0][0].publicKey).toBe(device.publicKey)
    expect(ended).toHaveBeenCalledWith(true)
    expect(phone.callMethod).toHaveBeenCalledTimes(1)
    expect(screen.peers[phone.publicKey]).toBeUndefined()
    expect(phone.peers[screen.publicKey]).toBeUndefined()
  })
  it('rejects a missing capability and never serves after cancellation', async () => {
    const { phone, screen, device, session } = await setup()
    session.close()
    const share = new AccessShareSession(phone, device.publicKey, 'write', mock())
    cleanup.push(() => share.close())
    await share.ready
    const sent = spyOn(phone, 'sendEvent')
    const fetch = (requestId: string) => screen.sendEvent(phone.publicKey, SCREEN_PAIRING_EVENT, { phase: 'fetch', requestId, device: device.publicKey }, 'web')
    await fetch('00'.repeat(32))
    expect(sent).not.toHaveBeenCalled()
    share.close()
    await fetch(share.request.requestId)
    expect(sent).not.toHaveBeenCalled()
    expect(parseAccessShareUrl(accessShareUrl(share.request).replace('app.asius.ai', 'wrong.example'))).toBeUndefined()
    expect(parseAccessShareUrl(accessShareUrl(share.request).slice(0, -1))).toBeUndefined()
  })
})
