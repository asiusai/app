import { toBase64Url } from './helpers.ts'
import { admissionHash, relayChallenge } from './relay-auth.ts'
import { createIdentity, signIdentity, type Identity } from './session.ts'
import { TransportClient, type PeerEnvelope } from './transport.ts'

type Room = {
  ws: WebSocket
  ready: boolean
  opening: Promise<void>
  cancel(reason?: string): void
  sequence: number
  members: Map<string, string>
  invitation?: string
  handoff: boolean
}
/** Device rooms plus an explicit, short-lived QR handoff inbox. No identity-wide socket. */
export class RelayClient extends TransportClient {
  onclose?: (room: string) => void
  private rooms = new Map<string, Room>()
  private url = ''
  constructor(identity: Identity) {
    super(identity, 'web')
  }
  static fromRandomKeys = async () => new RelayClient(await createIdentity())
  get ws() {
    return [...this.rooms.values()].find((room) => room.ready)?.ws
  }
  get connected() {
    return [...this.rooms.values()].some((room) => room.ready && room.ws.readyState === 1)
  }
  connectedTo(peer: string) {
    return this.rooms.get(peer)?.ready === true
  }

  connect = async (url: string, peer?: string, invitation?: string) => {
    if (this.url && this.url !== url) this.close()
    this.url = url.replace(/\/$/, '')
    if (peer) await this.openRoom(peer, invitation)
  }

  openRoom = async (peer: string, invitation?: string, handoff = false) => {
    const previous = this.rooms.get(peer)
    if (previous && previous.invitation === invitation && previous.handoff === handoff) return previous.opening
    if (!this.url) throw new Error('Relay is not configured')
    this.closeRoom(peer)
    // Reserve the room before asynchronous hashing so simultaneous callers share it.
    const admissionReady = invitation ? admissionHash(invitation) : Promise.resolve('')
    const ws = new WebSocket(`${this.url}${handoff ? `/v1/pairing/${peer}/${this.publicKey}` : `/v1/devices/${peer}/relay/${this.publicKey}`}`)
    let resolve!: () => void, reject!: (error: Error) => void
    const opening = new Promise<void>((yes, no) => {
      resolve = yes
      reject = no
    })
    const timer = setTimeout(() => {
      reject(new Error('Device admission timed out'))
      this.closeRoom(peer)
    }, 15000)
    const room: Room = {
      ws,
      ready: false,
      opening,
      cancel: (reason = 'Room closed') => {
        clearTimeout(timer)
        reject(new Error(reason))
      },
      sequence: 0,
      members: new Map(),
      invitation,
      handoff,
    }
    this.rooms.set(peer, room)
    let signing = false,
      delivery = Promise.resolve()
    // A browser cannot read why the relay refused a socket. Before admission the usual cause is an offline device or an expired code.
    const refused = handoff ? 'The pairing code is no longer open. Show a new QR code and scan it again.' : 'Could not reach the device over the internet. Check that the device is online, then try again.'
    ws.onclose = () => {
      if (this.rooms.get(peer) === room) this.closeRoom(peer, room.ready ? undefined : refused)
    }
    ws.onerror = () => {
      if (this.rooms.get(peer) === room) this.closeRoom(peer, room.ready ? undefined : refused)
    }
    ws.onmessage = (event) => {
      const next = delivery
        .catch(() => {})
        .then(async () => {
          if (this.rooms.get(peer) !== room) return
          const admission = await admissionReady
          if (this.rooms.get(peer) !== room) return
          const raw = String(event.data)
          const message = JSON.parse(raw)
          if (!room.ready) {
            if (message.type === 'challenge' && typeof message.challenge === 'string' && !signing) {
              signing = true
              const signature = toBase64Url(await signIdentity(this.identity, relayChallenge(peer, this.publicKey, message.challenge, admission)))
              if (this.rooms.get(peer) === room) ws.send(JSON.stringify({ type: 'authenticate', signature, key: this.identity.signingPublicKey, admission: admission || undefined }))
            } else if (message.type === 'ready' && signing) {
              room.ready = true
              clearTimeout(timer)
              resolve()
            } else throw new Error('Room authentication failed')
            return
          }
          if (message.type === 'join' && peer === this.publicKey) {
            // QR handoff admits one authenticated phone with the invitation capability.
            const accept = !!invitation && message.admission === admission && room.members.size === 0
            if (accept) room.members.set(message.from, message.connection)
            ws.send(JSON.stringify({ type: accept ? 'admit' : 'remove', connection: message.connection, sequence: ++room.sequence }))
            return
          }
          if (message.type === 'leave' && peer === this.publicKey) {
            if (room.members.get(message.from) === message.connection) {
              room.members.delete(message.from)
              this.forgetPeer(message.from)
            }
            return
          }
          if (message.type === 'peer') {
            if (peer === this.publicKey ? room.members.get(message.from) !== message.connection : message.from !== peer) throw new Error('Unexpected room sender')
            await this.receive(raw, message)
          } else if (message.type === 'error') this.onerror?.(message.error)
          else throw new Error('Invalid room message')
          if (Number.isSafeInteger(message.delivery) && this.rooms.get(peer) === room) ws.send(JSON.stringify({ type: 'ack', delivery: message.delivery }))
        })
      delivery = next.catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        this.onerror?.(message)
        if (!room.ready) this.closeRoom(peer, message)
      })
      return delivery
    }
    return opening
  }

  protected override sendEnvelope = async (message: PeerEnvelope) => {
    const room = this.rooms.get(message.to) ?? this.rooms.get(this.publicKey)
    if (!room?.ready || room.ws.readyState !== 1 || room.ws.bufferedAmount > 1024 * 1024) return false
    const connection = room.members.get(message.to)
    if (room === this.rooms.get(this.publicKey) && !connection) return false
    room.ws.send(JSON.stringify({ ...message, connection, sequence: ++room.sequence }))
    return true
  }

  protected sendRaw = async (text: string) => this.sendEnvelope(JSON.parse(text) as PeerEnvelope)
  closeRoom = (peer: string, reason?: string) => {
    const room = this.rooms.get(peer)
    if (!room) return
    this.rooms.delete(peer)
    room.cancel(reason)
    this.forgetPeer(peer)
    for (const member of room.members.keys()) this.forgetPeer(member)
    room.ws.close(1000)
    this.onclose?.(peer)
  }
  close = () => {
    for (const peer of [...this.rooms.keys()]) this.closeRoom(peer)
    this.resetSession()
  }
}
