import { expect, test } from 'bun:test'
import { waitForIceGathering } from './webrtc.ts'

class Gathering extends EventTarget {
  iceGatheringState = 'gathering'
  constructor(private readonly iceServers: RTCIceServer[]) {
    super()
  }
  getConfiguration() {
    return { iceServers: this.iceServers }
  }
  candidate(type: string | null) {
    this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: type ? { type } : null }))
  }
  wait() {
    return waitForIceGathering(this as unknown as RTCPeerConnection)
  }
}

test('non-trickle offers wait for a delayed TURN candidate beyond the old 1.5-second limit', async () => {
  const pc = new Gathering([{ urls: 'turns:turn.example:443?transport=tcp' }])
  let finished = false
  const waiting = pc.wait().then(() => {
    finished = true
  })
  pc.candidate('srflx')
  await Bun.sleep(1700)
  expect(finished).toBe(false)
  pc.candidate('relay')
  await waiting
  expect(finished).toBe(true)
})

test('STUN-only and local offers keep their fast gathering paths', async () => {
  const stun = new Gathering([{ urls: 'stun:stun.example:3478' }])
  const waiting = stun.wait()
  stun.candidate('srflx')
  await waiting
  const local = new Gathering([])
  const localWaiting = local.wait()
  local.candidate(null)
  await localWaiting
})

test('finished gathering does not wait for an unavailable TURN server', async () => {
  const pc = new Gathering([{ urls: ['turn:turn.example:3478'] }])
  const waiting = pc.wait()
  pc.iceGatheringState = 'complete'
  pc.dispatchEvent(new Event('icegatheringstatechange'))
  await waiting
  await pc.wait()
})
