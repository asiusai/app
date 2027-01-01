import { expect, test } from 'bun:test'
import { HevcPlayback } from './route-hevc.ts'

type WorkerRequest = { id: number; kind: 'init' | 'media'; bytes: Uint8Array; media?: Uint8Array }

class FakeWorker {
  readonly messages: WorkerRequest[] = []
  terminated = false
  private readonly listeners = new Map<string, Set<(event: any) => void>>()

  addEventListener(type: string, listener: (event: any) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: (event: any) => void) {
    this.listeners.get(type)?.delete(listener)
  }

  postMessage(data: WorkerRequest) {
    this.messages.push(data)
    onWorkerMessage?.(this, data)
  }

  terminate() {
    this.terminated = true
  }

  emitMessage(data: unknown) {
    if (this.terminated) return
    for (const listener of [...(this.listeners.get('message') ?? [])]) listener({ data })
  }

  emitError() {
    if (this.terminated) return
    for (const listener of [...(this.listeners.get('error') ?? [])]) listener(new Event('error'))
  }
}

let onWorkerMessage: ((worker: FakeWorker, data: WorkerRequest) => void) | undefined

async function withFakeWorkers(run: (workers: FakeWorker[]) => Promise<void>) {
  const names = ['Worker', 'VideoEncoder', 'navigator'] as const
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const workers: FakeWorker[] = []
  class TrackedWorker extends FakeWorker {
    constructor() {
      super()
      workers.push(this)
    }
  }
  onWorkerMessage = undefined
  try {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TrackedWorker })
    Object.defineProperty(globalThis, 'VideoEncoder', { configurable: true, value: class {} })
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgentData: {}, hardwareConcurrency: 8 } })
    await run(workers)
  } finally {
    onWorkerMessage = undefined
    names.forEach((name, i) => (originals[i] ? Object.defineProperty(globalThis, name, originals[i]!) : Reflect.deleteProperty(globalThis, name)))
  }
}

const initBytes = new Uint8Array([1, 2, 3])
const mediaBytes = new Uint8Array([4, 5, 6])
const expectedInit = new Uint8Array([10, 20, 30])
const decodedMedia = new Uint8Array([40, 50, 60])

test('warming worker init mismatch never accepts media messages or stalls transcode', async () => {
  await withFakeWorkers(async (workers) => {
    const playback = new HevcPlayback({ workers: 2 })
    try {
      onWorkerMessage = (worker, request) => {
        if (worker === workers[0]) {
          if (request.kind === 'init') queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: expectedInit.slice(), codec: 'avc1.640028', media: decodedMedia.slice() }))
          else queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: new Uint8Array([request.bytes[0]! + 1]) }))
        }
      }
      const controller = new AbortController()
      await playback.prepare(initBytes, mediaBytes, controller.signal)
      expect(workers).toHaveLength(2)
      const [first, warming] = workers as [FakeWorker, FakeWorker]
      expect(warming.messages.map((message) => message.kind)).toEqual(['init'])

      // Repeated prepare for the next segment must not exceed targetWorkers while candidate warms.
      const nextSegment = await playback.prepare(initBytes, new Uint8Array([7]), controller.signal)
      expect(nextSegment.media).toEqual(new Uint8Array([8]))
      expect(workers).toHaveLength(2)

      // Concurrent transcode requests while candidate is warming must go only to the ready worker.
      const [a, b] = await Promise.all([playback.transcode(new Uint8Array([11]), controller.signal), playback.transcode(new Uint8Array([12]), controller.signal)])
      expect(a).toEqual(new Uint8Array([12]))
      expect(b).toEqual(new Uint8Array([13]))
      expect(warming.messages.map((message) => message.kind)).toEqual(['init'])

      // Resolving the warming worker with a mismatched H.264 init terminates it without hanging anything.
      warming.emitMessage({ id: warming.messages[0]!.id, bytes: new Uint8Array([99, 99, 99]), codec: 'avc1.640028', media: decodedMedia.slice() })
      await Bun.sleep(0)
      expect(warming.terminated).toBe(true)
      expect(warming.messages.map((message) => message.kind)).toEqual(['init'])

      const after = await playback.transcode(new Uint8Array([21]), controller.signal)
      expect(after).toEqual(new Uint8Array([22]))
      expect(first.terminated).toBe(false)
    } finally {
      playback.destroy()
    }
  })
})

test('warming worker init failure never accepts media messages, while matching init joins the pool', async () => {
  await withFakeWorkers(async (workers) => {
    const playback = new HevcPlayback({ workers: 2 })
    try {
      onWorkerMessage = (worker, request) => {
        if (worker === workers[0]) {
          if (request.kind === 'init') queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: expectedInit.slice(), codec: 'avc1.640028', media: decodedMedia.slice() }))
          else queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: new Uint8Array([request.bytes[0]! + 1]) }))
        }
      }
      const controller = new AbortController()
      await playback.prepare(initBytes, mediaBytes, controller.signal)
      const [, failing] = workers as [FakeWorker, FakeWorker]
      expect(failing.messages.map((message) => message.kind)).toEqual(['init'])

      // Queue media while candidate is warming, then fail candidate init.
      const transcoded = playback.transcode(new Uint8Array([31]), controller.signal)
      failing.emitMessage({ id: failing.messages[0]!.id, error: 'decoder init failed' })
      expect(await transcoded).toEqual(new Uint8Array([32]))
      await Bun.sleep(0)
      expect(failing.terminated).toBe(true)
      expect(failing.messages.map((message) => message.kind)).toEqual(['init'])

      // Next segment tops up with a fresh worker; matching init promotes it into the pool.
      onWorkerMessage = (worker, request) => {
        if (request.kind === 'init') queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: expectedInit.slice(), codec: 'avc1.640028', media: decodedMedia.slice() }))
        else queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: new Uint8Array([request.bytes[0]! + 2]) }))
      }
      await playback.prepare(initBytes, new Uint8Array([40]), controller.signal)
      await Bun.sleep(0)
      expect(workers).toHaveLength(3)
      const promoted = workers[2]!
      expect(promoted.terminated).toBe(false)

      // Two concurrent fragments spread across both ready workers.
      const [x, y] = await Promise.all([playback.transcode(new Uint8Array([50]), controller.signal), playback.transcode(new Uint8Array([60]), controller.signal)])
      expect(x).toEqual(new Uint8Array([52]))
      expect(y).toEqual(new Uint8Array([62]))
      expect(promoted.messages.some((message) => message.kind === 'media')).toBe(true)
    } finally {
      playback.destroy()
    }
  })
})

test('failing worker rejects queued fragments immediately without posting to the terminated worker', async () => {
  for (const mode of ['error-reply', 'error-event'] as const) {
    await withFakeWorkers(async (workers) => {
      const playback = new HevcPlayback({ workers: 1 })
      try {
        onWorkerMessage = (worker, request) => {
          if (request.kind === 'init') queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: expectedInit.slice(), codec: 'avc1.640028', media: decodedMedia.slice() }))
        }
        const controller = new AbortController()
        await playback.prepare(initBytes, mediaBytes, controller.signal)
        const worker = workers[0]!

        // Queue two fragments onto the same worker.
        const first = playback.transcode(new Uint8Array([1]), controller.signal)
        const second = playback.transcode(new Uint8Array([2]), controller.signal)
        await Bun.sleep(0)
        expect(worker.messages.filter((message) => message.kind === 'media')).toHaveLength(1)

        const startedAt = performance.now()
        const firstMediaId = worker.messages.find((message) => message.kind === 'media')!.id
        if (mode === 'error-reply') worker.emitMessage({ id: firstMediaId, error: 'decode crashed' })
        else worker.emitError()

        const results = await Promise.allSettled([first, second])
        expect(performance.now() - startedAt).toBeLessThan(1000)
        expect(results[0]!.status).toBe('rejected')
        expect(results[1]!.status).toBe('rejected')
        expect(worker.terminated).toBe(true)
        // The queued second fragment must never have been posted to the terminated worker.
        expect(worker.messages.filter((message) => message.kind === 'media')).toHaveLength(1)
      } finally {
        playback.destroy()
      }
    })
  }
})

test('destroy terminates warming workers as well as active workers', async () => {
  await withFakeWorkers(async (workers) => {
    const playback = new HevcPlayback({ workers: 3 })
    onWorkerMessage = (worker, request) => {
      if (worker === workers[0] && request.kind === 'init') {
        queueMicrotask(() => worker.emitMessage({ id: request.id, bytes: expectedInit.slice(), codec: 'avc1.640028', media: decodedMedia.slice() }))
      }
    }
    const controller = new AbortController()
    await playback.prepare(initBytes, mediaBytes, controller.signal)
    expect(workers).toHaveLength(3)
    expect(workers[1]!.terminated).toBe(false)
    expect(workers[2]!.terminated).toBe(false)

    playback.destroy()
    expect(workers.every((worker) => worker.terminated)).toBe(true)

    // Destroying while the first worker is still initializing also terminates it and rejects prepare.
    onWorkerMessage = undefined
    const pending = playback.prepare(initBytes, mediaBytes, controller.signal)
    await Bun.sleep(0)
    expect(workers).toHaveLength(4)
    const firstWarming = workers[3]!
    expect(firstWarming.terminated).toBe(false)
    playback.destroy()
    expect(firstWarming.terminated).toBe(true)
    await expect(pending).rejects.toThrow('Playback stopped')
  })
})
