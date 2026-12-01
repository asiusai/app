const ICE_GATHER_DEADLINE_MS = 1500
const ICE_RELAY_GATHER_DEADLINE_MS = 8000

export type AthenaCamera = 'wideRoad' | 'road' | 'driver'

export const stripMdnsCandidates = (sdp: string) =>
  sdp
    .split(/\r\n|\n/)
    .filter((line) => !line.startsWith('a=candidate:') || !line.split(' ')[4]?.endsWith('.local'))
    .map((line) => line.replace(/[\w-]+\.local\b/g, '0.0.0.0'))
    .join('\r\n')

export const waitForIceGathering = (pc: RTCPeerConnection) =>
  new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()

    let done = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (done) return
      done = true
      pc.removeEventListener('icecandidate', onIceCandidate)
      pc.removeEventListener('icegatheringstatechange', onIceGatheringStateChange)
      if (timeout) clearTimeout(timeout)
      resolve()
    }
    const hasTurnServer = pc.getConfiguration().iceServers?.some((server) => (typeof server.urls === 'string' ? [server.urls] : server.urls).some((url) => url.startsWith('turn:') || url.startsWith('turns:')))
    const onIceCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate || event.candidate.type === 'relay' || (!hasTurnServer && event.candidate.type === 'srflx')) finish()
    }
    const onIceGatheringStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }

    pc.addEventListener('icecandidate', onIceCandidate)
    pc.addEventListener('icegatheringstatechange', onIceGatheringStateChange)
    // Offers are sent once, without trickle ICE. Slow cellular TURN/TLS
    // allocations must finish before we copy the SDP and send it.
    timeout = setTimeout(finish, hasTurnServer ? ICE_RELAY_GATHER_DEADLINE_MS : ICE_GATHER_DEADLINE_MS)
  })
