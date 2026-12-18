import { StorageClient } from '../storage/client.ts'
import { routeFile } from '../storage/schema.ts'
import { downloadStorageVideo } from '../storage-video.ts'
import { DemoCloud, DEMO_STORAGE_ORIGIN } from './cloud.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoDeviceIdentity, unwrapDemoKey } from './keys.ts'
import { demoRecording } from './recording.ts'

type FetchAsset = (input: string, init?: RequestInit) => Promise<Response>

/**
 * The demo device's own copy of the demo drive. A device keeps its recordings in the clear; the demo keeps only
 * the stored, encrypted files, so the device opens them with its own grant. Its cameras and live state use this copy.
 */
export function demoFiles(fetchAsset: FetchAsset) {
  const cloud = new DemoCloud(fetchAsset)
  for (const file of demoRecording.files) cloud.uploaded.add(file.path)
  const client = new StorageClient({
    baseUrl: DEMO_STORAGE_ORIGIN,
    publicKey: DEMO_DEVICE_PUBLIC_KEY,
    security: {
      request: (method, path, body) => cloud.storage(method, path, body),
      unwrapKey: async (document, keyId) => unwrapDemoKey(document, keyId, await demoDeviceIdentity()),
    },
    fetch: (input, init) => cloud.fetch(input, init) ?? Promise.reject(new Error('The demo files are local')),
  })
  const file = (name: string) => {
    const stored = demoRecording.files.find((entry) => entry.file === name)
    const value = stored && routeFile(stored)
    if (!value) throw new Error(`The demo drive has no ${name}`)
    return value
  }
  return {
    /** A clear MP4 of a stored camera file, for example `0/fcamera.mp4`. */
    video: (name: string, signal = new AbortController().signal) => downloadStorageVideo(client, DEMO_DEVICE_PUBLIC_KEY, file(name), signal),
    /** The clear bytes of a stored object, for example `0/rlog.zst`. */
    bytes: (name: string, signal?: AbortSignal) => client.downloadBytes({ owner: DEMO_DEVICE_PUBLIC_KEY, path: file(name).path, signal }),
  }
}

let local: ReturnType<typeof demoFiles> | undefined
const videos = new Map<string, Promise<Blob>>()
const failed = (error: unknown) => new Error('Could not load the demo recording. Check your internet connection and try again.', { cause: error })
/** The device's copy in this app. Clear videos stay in memory for the next stream. */
export const demoDeviceFiles = {
  video(name: string) {
    let video = videos.get(name)
    if (!video) {
      local ??= demoFiles((input, init) => fetch(input, init))
      video = local.video(name)
      videos.set(name, video)
      video.catch(() => videos.delete(name))
    }
    return video.catch((error) => {
      throw failed(error)
    })
  },
  bytes(name: string, signal?: AbortSignal) {
    local ??= demoFiles((input, init) => fetch(input, init))
    return local.bytes(name, signal).catch((error) => {
      signal?.throwIfAborted()
      throw failed(error)
    })
  },
}
