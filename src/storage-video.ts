import { readMediaIndex, MEDIA_INDEX_BYTES } from './storage/media-index.ts'
import { sha256Base64Url, verifyMediaManifest } from './storage/crypto.ts'
import type { PresignedUrl, RouteFile } from './storage/schema.ts'
import type { StorageClient } from './storage/client.ts'
import { clearMp4Fragment, clearMp4Init } from './mp4-clear.ts'
import { withMp4Audio } from './mp4-playback.ts'
import type { PlaybackFile } from './route-playback.ts'

export type RouteMediaClient = Pick<StorageClient, 'downloadRange' | 'cencKey'>

// Download only the fragments needed for playback. The same verified client-side
// decryption also supplies original-file downloads and canvas clip rendering.
// Plain recordings use the same signed index and fragment hashes without decryption.
export function storageVideoFiles(client: RouteMediaClient, owner: string, files: RouteFile[]): PlaybackFile[] {
  return withMp4Audio(
    files.map((file): PlaybackFile => {
      let key: Promise<CryptoKey | undefined> | undefined
      let media: RouteFile['media']
      let download: PresignedUrl | undefined
      const prepare = () => {
        key ??= (async () => {
          // Reuse this signed URL for the fragments. Each new one costs an API round trip.
          const index = await client.downloadRange({ owner, path: file.path, offset: 0, length: MEDIA_INDEX_BYTES })
          download = index.download
          media = await readMediaIndex(index.bytes, owner, file.path)
          if (!media || media.owner !== owner || media.path !== file.path || !(await verifyMediaManifest(media))) throw new Error('Invalid device signature on this recording.')
          // The device-signed index declares the encryption. Plain recordings need no key.
          if (media.alg === 'none') {
            if (file.encryption !== 'none') throw new Error('Recording encryption does not match its listing.')
            return undefined
          }
          if (file.encryption === 'none') throw new Error('Recording encryption does not match its listing.')
          const derived = await client.cencKey(media)
          return crypto.subtle.importKey('raw', derived.key as Uint8Array<ArrayBuffer>, 'AES-CTR', false, ['decrypt'])
        })()
        return key
      }
      return {
        segment: file.segment,
        manifest: async (signal) => {
          await prepare()
          signal.throwIfAborted()
          return media!
        },
        read: async (fragment, signal) => {
          const secret = await prepare()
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
  )
}

export async function downloadStorageVideo(client: RouteMediaClient, owner: string, file: RouteFile, signal: AbortSignal) {
  const source = storageVideoFiles(client, owner, [file])[0]
  const manifest = await source.manifest(signal)
  const chunks: Uint8Array[] = []
  for (const fragment of manifest.fragments) {
    chunks.push(await source.read(fragment, signal))
    signal.throwIfAborted()
  }
  return new Blob(chunks as BlobPart[], { type: 'video/mp4' })
}
