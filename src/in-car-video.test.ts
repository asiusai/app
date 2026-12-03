import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { expect, test } from 'bun:test'
import type { AppClient } from './app-client.ts'
import { InCarVideo } from './in-car-video.ts'
import { createDemoDisplay } from './in-car-demo.ts'
import type { InCarFrame } from './in-car-stream.ts'
import { VideoPreparationError } from './turn.ts'

test('service authorization failures stop automatic retries', async () => {
  const failures: unknown[] = []
  const video = new InCarVideo(
    {} as AppClient,
    'device',
    {} as HTMLCanvasElement,
    () => {},
    () => {},
    async () => {
      throw new VideoPreparationError('Enable Asius services')
    },
    undefined,
    (message, retryable) => failures.push([message, retryable]),
  )
  await video.start()
  expect(video.active).toBe(false)
  expect(failures).toEqual([['Enable Asius services', false]])
})

test('closing during startup ignores a late failure instead of starting recovery', async () => {
  let reject!: (error: Error) => void
  const waiting = new Promise<RTCIceServer[]>((_resolve, fail) => {
    reject = fail
  })
  const status: string[] = []
  let retries = 0
  const video = new InCarVideo(
    {} as AppClient,
    'device',
    {} as HTMLCanvasElement,
    () => {},
    (message) => status.push(message),
    () => waiting,
    undefined,
    () => {
      retries++
    },
  )
  const starting = video.start()
  video.stop()
  reject(new Error('Connection closed'))
  await starting
  expect(status).toEqual([])
  expect(retries).toBe(0)
})

test('local demo in car browsers without a direct frame API never start a media player or peer connection', async () => {
  const names = ['navigator', 'MediaStreamTrackProcessor', 'ImageCapture'] as const
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const errors: string[] = []
  let iceRequests = 0
  try {
    Object.defineProperty(globalThis, 'MediaStreamTrackProcessor', { configurable: true, value: undefined })
    Object.defineProperty(globalThis, 'ImageCapture', { configurable: true, value: undefined })
    for (const userAgent of ['Tesla/2026', 'QtCarBrowser']) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent } })
      const video = new InCarVideo(
        {} as AppClient,
        DEMO_DEVICE_PUBLIC_KEY,
        {} as HTMLCanvasElement,
        () => {},
        (error) => errors.push(error),
        async () => {
          iceRequests++
          return []
        },
      )
      await video.start()
      expect(video.active).toBe(false)
    }
    expect(iceRequests).toBe(0)
    expect(errors).toEqual(Array(2).fill('This browser does not support live camera canvas frames'))
  } finally {
    names.forEach((name, i) => (originals[i] ? Object.defineProperty(globalThis, name, originals[i]!) : Reflect.deleteProperty(globalThis, name)))
  }
})

test('live telemetry and camera selection share the video-only peer connection', async () => {
  const names = ['RTCPeerConnection', 'RTCRtpReceiver', 'MediaStreamTrackProcessor'] as const
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const sent: any[] = [],
    transceivers: string[] = [],
    methods: string[] = [],
    received: InCarFrame[] = [],
    disconnected: unknown[] = []
  const channel = {
    readyState: 'open',
    binaryType: '',
    onopen: () => {},
    onclose: () => {},
    onmessage: (_: { data: string }) => {},
    send: (data: string) => sent.push(JSON.parse(data)),
    close() {
      this.readyState = 'closed'
    },
  }
  let peer: Peer
  class Peer {
    signalingState = 'stable'
    iceGatheringState = 'complete'
    localDescription = { sdp: 'video-only', type: 'offer' }
    constructor() {
      peer = this
    }
    createDataChannel() {
      return channel
    }
    addTransceiver(kind: string, options: { direction: string }) {
      transceivers.push(kind)
      expect(options.direction).toBe('recvonly')
      return { setCodecPreferences() {} }
    }
    getTransceivers() {
      return [
        {
          receiver: { track: { stop() {} } },
          stop: () => {
            if (this.signalingState === 'closed') throw new Error('Peer connection is closed')
          },
        },
      ]
    }
    createOffer() {
      return Promise.resolve(this.localDescription)
    }
    setLocalDescription() {
      return Promise.resolve()
    }
    setRemoteDescription() {
      return Promise.resolve()
    }
    close() {}
  }
  const app = {
    callMethod: async (_: string, method: string, params: unknown) => {
      methods.push(method)
      expect(params).toMatchObject({ cameras: ['driver'], bridge_services_out: [], inCar: true })
      expect(params).not.toHaveProperty('cabana')
      return { sdp: 'answer', type: 'answer' }
    },
  } as unknown as AppClient
  const video = new InCarVideo(
    app,
    DEMO_DEVICE_PUBLIC_KEY,
    {} as HTMLCanvasElement,
    () => {},
    () => {},
    async () => [],
    (frame) => received.push(frame),
    (message, retryable) => disconnected.push([message, retryable]),
  )
  try {
    Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: Peer })
    Object.defineProperty(globalThis, 'RTCRtpReceiver', { configurable: true, value: { getCapabilities: () => ({ codecs: [] }) } })
    Object.defineProperty(globalThis, 'MediaStreamTrackProcessor', { configurable: true, value: class {} })
    video.switchCamera('driver')
    await video.start()
    channel.onopen()
    expect(transceivers).toEqual(['video'])
    expect(methods).toEqual(['startStream'])
    expect(sent[0]).toEqual({ type: 'livestreamCameraSwitch', data: { camera: 'driver' } })
    expect(sent[1]).toEqual({ type: 'inCarState', id: 1 })
    channel.onmessage({ data: JSON.stringify(await createDemoDisplay(99)) })
    expect(received).toHaveLength(0)
    // A malformed response must not cancel the retry timer.
    channel.onmessage({ data: JSON.stringify({ type: 'inCarState', id: 1, state: {} }) })
    await Bun.sleep(2100)
    expect(sent.at(-1)).toEqual({ type: 'inCarState', id: 2 })
    channel.onmessage({ data: JSON.stringify(await createDemoDisplay(1)) })
    expect(received).toHaveLength(0)
    channel.onmessage({ data: JSON.stringify(await createDemoDisplay(2)) })
    expect(received).toHaveLength(1)
    expect(performance.now() - received[0]!.requestedAt).toBeLessThan(1000)
    peer!.signalingState = 'closed'
    channel.onmessage({ data: JSON.stringify({ type: 'disconnect', data: 'Another device has connected, closing this session.' }) })
    expect(disconnected).toEqual([['Another device has connected, closing this session.', false]])
    expect(video.active).toBe(false)
    video.stop()
    const count = sent.length
    await Bun.sleep(150)
    expect(sent).toHaveLength(count)
    expect(methods).toEqual(['startStream'])
  } finally {
    video.stop()
    names.forEach((name, i) => (originals[i] ? Object.defineProperty(globalThis, name, originals[i]!) : Reflect.deleteProperty(globalThis, name)))
  }
})
