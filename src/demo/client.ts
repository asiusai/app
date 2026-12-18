import { DemoDevice } from './device.ts'
import { createDemoStream } from './stream.ts'
import { createDemoDisplay } from './display.ts'
import { DemoCloud, DEMO_STORAGE_ORIGIN } from './cloud.ts'
import { demoAccess, unwrapDemoKey } from './keys.ts'
import { createStorageIdentity } from '../storage/key-wrap.ts'
import type { AccessDocument } from '../storage/schema.ts'
import type { RouteLogFrame } from '../route-log.ts'
import type { CameraName } from '../webrtc.ts'
import type { AppClient, AppClientState } from '../app-client.ts'
import type { AuthRequest, AuthService, EventListener } from '../core/types.ts'
import { DEMO_DEVICE_PUBLIC_KEY, DEMO_INVITATION_PREFIX, demoInvitation } from './identity.ts'

/**
 * The demo device behind the normal client contract. Calls for the demo device go to the local
 * device, and its API and storage requests to the local cloud. Everything else reaches the real client.
 */
export const createDemoClient = (client: AppClient): AppClient => {
  // A device grants the recording keys to the key an app sends when it pairs. The demo device grants them to a
  // recording key of this demo session, so the app's own recording key never reaches the demo.
  const appKeys = createStorageIdentity().then((keys) => ({ ...keys, publicKey: client.publicKey }))
  let access: Promise<AccessDocument> | undefined
  const grantedAccess = () => {
    access ??= appKeys.then((keys) => demoAccess([{ publicKey: keys.publicKey, storagePublicKey: keys.storagePublicKey }]))
    return access
  }
  const cloud = new DemoCloud(globalThis.fetch.bind(globalThis), grantedAccess)
  // The app reads the device's registration, storage pointer, and stored files with fetch.
  const realFetch = globalThis.fetch
  globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => cloud.fetch(input, init) ?? realFetch(input, init), { preconnect: realFetch.preconnect })
  let demoActive = true
  let demoPresent = true
  const createdAt = Date.now() / 1000
  const cleanups = new Set<() => void>()
  const listeners = new Set<EventListener>()
  let telemetryTimer: ReturnType<typeof setInterval> | undefined
  let transportState: boolean | undefined
  const event = (name: string, payload: unknown) => {
    client.onevent?.(name, payload, DEMO_DEVICE_PUBLIC_KEY)
    for (const listener of [...listeners]) listener(name, payload, DEMO_DEVICE_PUBLIC_KEY)
  }
  const emit = () => {
    if (!demoActive || !demoPresent) return
    if (transportState !== device.connected) {
      transportState = device.connected
      client.ontransportchange?.({ kind: 'web', connected: device.connected, connecting: false })
    }
    if (!device.connected) {
      for (const cleanup of [...cleanups]) cleanup()
      return
    }
    client.onpeeractivity?.('web', DEMO_DEVICE_PUBLIC_KEY)
    event('liveState', device.snapshot())
  }
  const device: DemoDevice = new DemoDevice({
    publicKey: client.publicKey,
    label: client.label,
    cloud,
    emit: event,
    changed: emit,
    stream: (params) => createDemoStream(params, cleanups, demoFrame, () => device.drivenSeconds()),
  })
  const demoFrame = async (id: number, recorded: RouteLogFrame | undefined, camera: CameraName) => {
    const frame = await createDemoDisplay(id, recorded, camera)
    const state = device.snapshot()
    Object.assign(frame.state.services.deviceState!, state.services.deviceState)
    Object.assign(frame.state.services.carState!, state.services.carState)
    Object.assign(frame.state.services.selfdriveState!, state.services.selfdriveState)
    Object.assign(frame.state.services.driverMonitoringState!, state.services.driverMonitoringState)
    frame.state.isMetric = device.params.IsMetric !== false
    frame.state.alwaysOnDM = !!device.params.AlwaysOnDM
    frame.state.confidence = 0.9
    frame.state.alert = state.services.selfdriveState.alertSize === 'none' ? null : { ...state.services.selfdriveState, alertType: 'driverDistracted/softDisable', alertHudVisual: 'steerRequired' }
    return frame
  }
  const start = () => {
    clearInterval(telemetryTimer)
    telemetryTimer = setInterval(emit, 1000)
    device.resume()
    emit()
  }
  const stop = () => {
    clearInterval(telemetryTimer)
    telemetryTimer = undefined
    transportState = undefined
    for (const cleanup of [...cleanups]) cleanup()
  }
  return new Proxy(client, {
    set(target, property, value) {
      if (property === 'ontransportchange') {
        target.ontransportchange = value ? (state) => value(demoActive && state.kind === 'web' ? { kind: 'web', connected: telemetryTimer !== undefined && device.connected, connecting: false } : state) : undefined
        return true
      }
      return Reflect.set(target, property, value, target)
    },
    get(target, property) {
      if (property === 'peers') return demoPresent ? { ...target.peers, [DEMO_DEVICE_PUBLIC_KEY]: { publicKey: DEMO_DEVICE_PUBLIC_KEY, label: device.name, deviceType: 'asius-v0', createdAt } } : target.peers
      if (property === 'connect') return (url: string) => (demoActive ? Promise.resolve(start()) : target.connect(url))
      if (property === 'configure')
        return (options: Parameters<AppClient['configure']>[0]) => {
          demoActive = options.peer === DEMO_DEVICE_PUBLIC_KEY
          if (!demoActive) {
            stop()
            target.configure(options)
            return
          }
          if (target.native) target.configure({ ...options, peer: '', active: false })
          if (options.active) start()
          else stop()
        }
      if (property === 'callMethod') return (to: string, method: string, params?: unknown, timeout?: number) => (to === DEMO_DEVICE_PUBLIC_KEY ? device.call(method, params) : target.callMethod(to, method, params, timeout))
      if (property === 'sendEvent')
        return async (to: string, name: string, payload?: unknown, preferred?: 'web' | 'bluetooth') => (to === DEMO_DEVICE_PUBLIC_KEY ? device.event(name, payload) : target.sendEvent(to, name, payload, preferred))
      if (property === 'authenticatedRequest')
        return (service: AuthService, path: string, options: AuthRequest = {}) =>
          service === 'storage' && options.storageOrigin === DEMO_STORAGE_ORIGIN ? cloud.storage(options.method ?? 'GET', path, options.body) : target.authenticatedRequest(service, path, options)
      if (property === 'unwrapRecordingKey')
        return (document: AccessDocument, keyId: string) => (document.owner === DEMO_DEVICE_PUBLIC_KEY ? appKeys.then((keys) => unwrapDemoKey(document, keyId, keys)) : target.unwrapRecordingKey(document, keyId))
      if (property === 'addPairingToken') return async (token: string) => (token.startsWith(DEMO_INVITATION_PREFIX) ? demoInvitation(token) : target.addPairingToken(token))
      if (property === 'pair')
        return async (token: string, signal?: AbortSignal) => {
          if (!token.startsWith(DEMO_INVITATION_PREFIX)) return target.pair(token, signal)
          signal?.throwIfAborted()
          if (!demoInvitation(token)) throw new Error('Demo invitation expired')
          demoPresent = true
          device.addPeer(target.publicKey, target.label)
          const peer = { publicKey: DEMO_DEVICE_PUBLIC_KEY, label: device.name, deviceType: 'asius-v0', createdAt }
          target.onpair?.(peer)
          return peer
        }
      if (property === 'subscribeEvents')
        return (listener: EventListener) => {
          listeners.add(listener)
          const unsubscribe = target.subscribeEvents(listener)
          return () => {
            listeners.delete(listener)
            unsubscribe()
          }
        }
      if (property === 'transportConnected')
        return (kind: 'web' | 'bluetooth', peer?: string) =>
          peer === DEMO_DEVICE_PUBLIC_KEY || (!peer && demoActive) ? kind === 'web' && demoActive && telemetryTimer !== undefined && device.connected : target.transportConnected(kind, peer)
      if (property === 'removePeer')
        return (key: string) => {
          if (key !== DEMO_DEVICE_PUBLIC_KEY) return target.removePeer(key)
          stop()
          demoPresent = false
          return true
        }
      if (property === 'exportState')
        return (): AppClientState => {
          const exported = target.exportState(),
            peers = { ...exported.peers }
          delete peers[DEMO_DEVICE_PUBLIC_KEY]
          return { ...exported, peers }
        }
      if (property === 'close')
        return (kind?: 'web' | 'bluetooth') => {
          if (kind !== 'bluetooth') stop()
          target.close(kind)
        }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
