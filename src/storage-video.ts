import { readMediaIndex, MEDIA_INDEX_BYTES } from './storage/media-index.ts'
import { sha256Base64Url } from './storage/crypto.ts'
import type { PresignedUrl, RouteFile } from './storage/schema.ts'
import type { StorageClient } from './storage/client.ts'
import { clearMp4Fragment, clearMp4Init } from './mp4-clear.ts'
import { withMp4Audio } from './mp4-playback.ts'
import type { PlaybackFile } from './route-playback.ts'

export type RouteMediaClient = Pick<StorageClient, 'downloadRange' | 'cencKey'>

const audioTracks = new WeakMap<RouteMediaClient, Map<string, boolean>>()
const audioListeners = new Set<() => void>()

export function cachedAudioTrack(client: RouteMediaClient, owner: string, path: string): boolean | undefined {
  return audioTracks.get(client)?.get(`${owner}:${path}`)
}

export function subscribeAudioTracks(listener: () => void) {
  audioListeners.add(listener)
  return () => {
    audioListeners.delete(listener)
  }
}

function rememberAudioTrack(client: RouteMediaClient, owner: string, path: string, hasAudio: boolean) {
  let byPath = audioTracks.get(client)
  if (!byPath) {
    byPath = new Map()
    audioTracks.set(client, byPath)
  }
  const key = `${owner}:${path}`
  if (byPath.get(key) === hasAudio) return
  byPath.set(key, hasAudio)
  for (const listener of audioListeners) listener()
}

// Download only the fragments needed for playback. The same verified client-side
// decryption also supplies original-file downloads and canvas clip rendering.
// Plain recordings use the same signed index and fragment hashes without decryption.
export function storageVideoFiles(client: RouteMediaClient, owner: string, files: RouteFile[]): PlaybackFile[] {
  return withMp4Audio(
    files.map((file): PlaybackFile => {
      let key: { promise: Promise<CryptoKey | undefined>; abort: AbortController; users: number } | undefined
      let media: RouteFile['media']
      let download: PresignedUrl | undefined
      const prepare = async (signal?: AbortSignal) => {
        signal?.throwIfAborted()
        if (!key || key.abort.signal.aborted) {
          const abort = new AbortController()
          const pending = (async () => {
            // Reuse this signed URL for the fragments. Each new one costs an API round trip.
            const index = await client.downloadRange({ owner, path: file.path, offset: 0, length: MEDIA_INDEX_BYTES, signal: abort.signal })
            download = index.download
            // readMediaIndex checks owner, path, and the ML-DSA-65 manifest signature.
            media = await readMediaIndex(index.bytes, owner, file.path)
            // The device-signed index declares the encryption. Plain recordings need no key.
            if (media.alg === 'none') {
              if (file.encryption !== 'none') throw new Error('Recording encryption does not match its listing.')
              return undefined
            }
            if (file.encryption === 'none') throw new Error('Recording encryption does not match its listing.')
            const derived = await client.cencKey(media)
            return crypto.subtle.importKey('raw', derived.key as Uint8Array<ArrayBuffer>, 'AES-CTR', false, ['decrypt'])
          })()
          const entry = {
            abort,
            users: 0,
            promise: pending.catch((error) => {
              if (key === entry) key = undefined
              throw error
            }),
          }
          void entry.promise.catch(() => {})
          key = entry
        }
        const entry = key
        if (!signal) return entry.promise
        entry.users++
        return new Promise<CryptoKey | undefined>((resolve, reject) => {
          let done = false
          const finish = () => {
            if (done) return false
            done = true
            signal.removeEventListener('abort', cancel)
            entry.users--
            queueMicrotask(() => {
              if (!entry.users && key === entry && !media) {
                key = undefined
                entry.abort.abort()
              }
            })
            return true
          }
          const cancel = () => {
            if (finish()) reject(signal.reason)
          }
          signal.addEventListener('abort', cancel, { once: true })
          void entry.promise.then(
            (secret) => {
              if (finish()) resolve(secret)
            },
            (error) => {
              if (finish()) reject(error)
            },
          )
        })
      }
      return {
        segment: file.segment,
        manifest: async (signal) => {
          await prepare(signal)
          signal.throwIfAborted()
          return media!
        },
        read: async (fragment, signal) => {
          const secret = await prepare(signal)
          signal.throwIfAborted()
          const signed = media!.fragments.find((part) => part.offset === fragment.offset && part.length === fragment.length)
          if (!signed) throw new Error('Fragment is missing from the signed recording manifest.')
          const result = await client.downloadRange({ owner, path: file.path, offset: fragment.offset, length: fragment.length, signal, download: download && download.expiresAt > Date.now() + 5000 ? download : undefined })
          download = result.download
          if ((await sha256Base64Url(result.bytes)) !== signed.sha256) throw new Error('Video fragment failed device signature verification.')
          signal.throwIfAborted()
          if (!secret) return result.bytes
          return fragment.kind === 'init' ? clearMp4Init(result.bytes) : clearMp4Fragment(result.bytes, secret, fragment.offset, signal)
        },
      }
    }),
  ).map((source, index) => {
    const path = files[index].path
    return {
      ...source,
      manifest: async (signal, timingOnly) => {
        const result = await source.manifest(signal, timingOnly)
        if (!timingOnly) rememberAudioTrack(client, owner, path, /mp4a/.test(result.contentType))
        return result
      },
    }
  })
}

export async function downloadStorageVideo(client: RouteMediaClient, owner: string, file: RouteFile, signal: AbortSignal) {
  const source = storageVideoFiles(client, owner, [file])[0]
  const manifest = await source.manifest(signal)
  const chunks = new Array<Uint8Array>(manifest.fragments.length)
  let next = 0
  const workers = Math.min(4, manifest.fragments.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < manifest.fragments.length) {
        signal.throwIfAborted()
        const index = next++
        chunks[index] = await source.read(manifest.fragments[index], signal)
      }
    }),
  )
  signal.throwIfAborted()
  return new Blob(chunks as BlobPart[], { type: 'video/mp4' })
}
