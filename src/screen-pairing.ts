import { z } from 'zod'
import { Address } from './device/helpers.ts'
import type { AppClient, AppPeer } from './app-client.ts'
import type { InviteRole } from './access-roles.tsx'

export const SCREEN_PAIRING_EVENT = 'screen-pairing'
export const SCREEN_PAIRING_SECONDS = 300
const RequestId = z.string().regex(/^[a-f0-9]{64}$/)
const Request = z.object({ publicKey: Address, requestId: RequestId })
const Offer = z.object({ phase: z.literal('offer'), requestId: RequestId, device: Address, pairingUrl: z.string().max(16384) })
export type ScreenPairingRequest = z.infer<typeof Request>
export type AccessShareRequest = ScreenPairingRequest & { device: string }
export type ScreenPairingState = { phase: 'opening' | 'waiting' | 'connecting' | 'expired' | 'error'; error?: string }
const screenSessions = new WeakMap<AppClient, ScreenPairingSession>()

export const createScreenPairingRequest = (publicKey: string): ScreenPairingRequest => ({
  publicKey,
  requestId: Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join(''),
})

export const screenPairingUrl = (request: ScreenPairingRequest) => `https://app.asius.ai/pair/approve#screen=${request.publicKey}.${request.requestId}`

export const pairingTokenFromUrl = (raw: string) => {
  try {
    const url = new URL(raw)
    if (url.origin !== 'https://app.asius.ai' || url.pathname !== '/pair' || url.search || url.username || url.password || raw.length > 16384) return undefined
    return new URLSearchParams(url.hash.slice(1)).get('token') || undefined
  } catch {
    return undefined
  }
}

export const parseScreenPairingUrl = (raw: string): ScreenPairingRequest | undefined => {
  try {
    const url = new URL(raw)
    if (url.origin !== 'https://app.asius.ai' || url.pathname !== '/pair/approve' || url.search || url.username || url.password || raw.length > 4096) return undefined
    const parts = new URLSearchParams(url.hash.slice(1)).get('screen')?.split('.')
    if (parts?.length !== 2) return undefined
    const parsed = Request.safeParse({ publicKey: parts[0], requestId: parts[1] })
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** The QR grants nothing. Only a device acknowledgement saves a peer. */
export class ScreenPairingSession {
  readonly request: ScreenPairingRequest
  private deadline = performance.now() + SCREEN_PAIRING_SECONDS * 1000
  private unsubscribe: () => void
  private timer: ReturnType<typeof setTimeout>
  private pending?: AbortController
  private closed = false
  private retry?: ReturnType<typeof setInterval>

  constructor(
    private client: AppClient,
    private onState: (state: ScreenPairingState) => void,
    private onPaired: (peer: AppPeer) => void,
    private source?: AccessShareRequest,
  ) {
    screenSessions.get(client)?.close()
    screenSessions.set(client, this)
    this.request = source ?? createScreenPairingRequest(client.publicKey)
    void client
      .openRelayRoom(this.request.publicKey, this.request.requestId, true)
      .then(() => {
        if (this.closed && screenSessions.get(client) === this) client.closeRelayRoom(this.request.publicKey)
        else if (!this.closed) {
          this.onState({ phase: 'waiting' })
          if (source) {
            const request = () => void client.sendEvent(source.publicKey, SCREEN_PAIRING_EVENT, { phase: 'fetch', requestId: source.requestId, device: source.device }, 'web').catch(() => {})
            this.retry = setInterval(request, 3000)
            request()
          }
        }
      })
      .catch((error) => {
        if (!this.closed) this.onState({ phase: 'error', error: error instanceof Error ? error.message : String(error) })
      })
    this.unsubscribe = client.subscribeEvents((name, payload, from) => {
      if (name === SCREEN_PAIRING_EVENT) void this.receive(payload, from)
    })
    this.timer = setTimeout(() => {
      this.close()
      this.onState({ phase: 'expired' })
    }, SCREEN_PAIRING_SECONDS * 1000)
  }

  private async receive(payload: unknown, from: string) {
    const offer = Offer.safeParse(payload)
    if (this.closed || performance.now() >= this.deadline || this.pending || !offer.success || offer.data.requestId !== this.request.requestId || from === this.client.publicKey) return
    const { device, pairingUrl } = offer.data
    if (this.source && (from !== this.source.publicKey || device !== this.source.device)) return
    const pending = new AbortController()
    this.pending = pending
    this.onState({ phase: 'connecting' })
    try {
      const token = pairingTokenFromUrl(pairingUrl)
      const invitation = token ? await this.client.addPairingToken(token) : undefined
      if (this.closed) return
      if (!invitation || invitation.publicKey !== device) throw new Error('The device pairing link is invalid or expired. Ask your phone to try again.')
      const peer = await this.client.pair(invitation.pairToken, pending.signal)
      if (this.closed) return
      // Send completion before navigation tears down this pairing screen.
      await this.client.sendEvent(from, SCREEN_PAIRING_EVENT, { phase: 'connected', requestId: this.request.requestId, device }, 'web')
      this.close()
      this.onPaired(peer)
    } catch (error) {
      if (this.closed) return
      const message = error instanceof Error ? error.message : String(error)
      this.onState({ phase: 'error', error: message })
      await this.client.sendEvent(from, SCREEN_PAIRING_EVENT, { phase: 'failed', requestId: this.request.requestId, device, error: message }, 'web').catch(() => {})
    } finally {
      this.pending = undefined
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearInterval(this.retry)
    this.unsubscribe()
    this.pending?.abort()
    if (screenSessions.get(this.client) === this) this.client.closeRelayRoom(this.request.publicKey)
  }
}

/** The device signs the role into the invitation. A car screen gets the read role. */
export const approveScreenPairing = async (client: AppClient, device: string, request: ScreenPairingRequest, role: InviteRole, signal: AbortSignal) => {
  Request.parse(request)
  if (request.publicKey === client.publicKey) throw new Error('This is this app’s own QR code. Choose Show QR in the other app.')
  if (!client.peers[device]) throw new Error('Select a device paired with this phone')
  if (signal.aborted) throw new Error('Pairing cancelled')
  const pairingUrl = await client.callMethod(device, 'getPairingUrl', { role }, 30_000)
  if (typeof pairingUrl !== 'string' || !pairingTokenFromUrl(pairingUrl)) throw new Error('The device did not return a pairing link. Try again.')
  if (signal.aborted) throw new Error('Pairing cancelled')
  await client.openRelayRoom(request.publicKey, request.requestId, true)
  if (signal.aborted) {
    client.closeRelayRoom(request.publicKey)
    throw new Error('Pairing cancelled')
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let sending = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      clearInterval(retry)
      unsubscribe()
      signal.removeEventListener('abort', abort)
      client.closeRelayRoom(request.publicKey)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(new Error('Pairing cancelled'))
    const unsubscribe = client.subscribeEvents((name, payload, from) => {
      if (name !== SCREEN_PAIRING_EVENT || from !== request.publicKey || !payload || typeof payload !== 'object') return
      const result = payload as Record<string, unknown>
      if (result.requestId !== request.requestId || result.device !== device) return
      if (result.phase === 'connected') finish()
      if (result.phase === 'failed') finish(new Error(typeof result.error === 'string' ? result.error : 'The other app could not connect to the device'))
    })
    const send = async () => {
      if (sending || settled) return
      sending = true
      try {
        await client.sendEvent(request.publicKey, SCREEN_PAIRING_EVENT, { phase: 'offer', requestId: request.requestId, device, pairingUrl }, 'web')
      } catch {
        // Retry while either browser reconnects. Reuse the same device invitation.
      } finally {
        sending = false
      }
    }
    const timeout = setTimeout(() => finish(new Error('No confirmation from the other app. Keep both apps open, check the device is online, then scan a new QR code.')), 30_000)
    const retry = setInterval(() => void send(), 3000)
    signal.addEventListener('abort', abort, { once: true })
    void send()
  })
}

export const accessShareUrl = (request: AccessShareRequest) =>
  `https://app.asius.ai/pair#share=${request.publicKey}.${request.requestId}.${request.device}`

export function parseAccessShareUrl(raw: string): AccessShareRequest | undefined {
  try {
    const url = new URL(raw)
    if (raw.length > 256 || url.origin !== 'https://app.asius.ai' || url.pathname !== '/pair' || url.search || url.username || url.password) return
    const parts = new URLSearchParams(url.hash.slice(1)).get('share')?.split('.')
    if (parts?.length !== 3) return
    const value = Request.extend({ device: Address }).safeParse({ publicKey: parts[0], requestId: parts[1], device: parts[2] })
    return value.success ? value.data : undefined
  } catch { return }
}

const shares = new WeakMap<AppClient, AccessShareSession>()
/** QR contains a short capability. Its signed invitation stays inside an encrypted handoff. */
export class AccessShareSession {
  readonly request: AccessShareRequest
  readonly ready: Promise<void>
  private unsubscribe: () => void
  private timer: ReturnType<typeof setTimeout>
  private closed = false
  private recipient?: string
  private pairingUrl?: string
  private sending = false
  constructor(private client: AppClient, device: string, role: InviteRole, private onEnd: (used: boolean) => void) {
    if (!client.peers[device]) throw new Error('Select a device paired with this app')
    shares.get(client)?.close()
    shares.set(client, this)
    const request = { ...createScreenPairingRequest(client.publicKey), device }
    this.request = request
    this.unsubscribe = client.subscribeEvents((name, payload, from) => {
      if (name === SCREEN_PAIRING_EVENT) void this.receive(payload, from)
    })
    this.timer = setTimeout(() => { this.close(); onEnd(false) }, SCREEN_PAIRING_SECONDS * 1000)
    this.ready = (async () => {
      const url = await client.callMethod(device, 'getPairingUrl', { role }, 30_000)
      if (this.closed) return
      if (typeof url !== 'string' || !pairingTokenFromUrl(url)) throw new Error('The device did not return an access code.')
      this.pairingUrl = url
      await client.openRelayRoom(client.publicKey, request.requestId, true)
      if (this.closed && shares.get(client) === this) client.closeRelayRoom(client.publicKey)
    })().catch((error) => { this.close(); throw error })
  }
  private async receive(payload: unknown, from: string) {
    if (this.closed || !this.pairingUrl || from === this.client.publicKey || !payload || typeof payload !== 'object') return
    const value = payload as Record<string, unknown>
    if (value.requestId !== this.request.requestId || value.device !== this.request.device || (this.recipient && from !== this.recipient)) return
    if (value.phase === 'connected' && from === this.recipient) { this.close(); this.onEnd(true); return }
    if (value.phase !== 'fetch' || this.sending) return
    this.recipient = from
    this.sending = true
    try {
      await this.client.sendEvent(from, SCREEN_PAIRING_EVENT, { phase: 'offer', requestId: this.request.requestId,
        device: this.request.device, pairingUrl: this.pairingUrl }, 'web')
    } catch { /* The receiver retries until its deadline. */ }
    finally { this.sending = false }
  }
  close() {
    this.closed = true
    this.pairingUrl = undefined
    clearTimeout(this.timer)
    this.unsubscribe()
    if (shares.get(this.client) === this) this.client.closeRelayRoom(this.client.publicKey)
  }
}
