import { encryptedLogCache } from './encrypted-log-cache.ts'
import { fromBase64Url } from '../device/helpers.ts'
import { assertRouteEncryption, isPlain, parseSummary, plainSummaryText, type StorageClient } from './client.ts'
import { canonicalJSON, decodeEncryptedObject, sha256Base64Url, verifyMediaManifest } from './crypto.ts'
import { DownloadUrls, NO_ENCRYPTION, Recording, RecordingFileList, type MediaManifest, type PublishedRoute, routeFile, summaryPath } from './schema.ts'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

// This client has no app identity or folder key. It can read only files explicitly
// published by the device, using an independent encryption key for each file.
export class PublishedRouteClient {
  private readonly filesByPath: Map<string, PublishedRoute['files'][number]>
  private readonly keysByPath: Map<string, PublishedRoute['keys'][number]>

  constructor(
    private readonly baseUrl: string,
    readonly route: PublishedRoute,
  ) {
    this.filesByPath = new Map(route.files.map((file) => [file.path, file]))
    this.keysByPath = new Map(route.keys.map((key) => [key.path, key]))
  }

  static async load(baseUrl: string, owner: string, routeId: string, signal?: AbortSignal) {
    const encoded = encodeURIComponent(routeId)
    const [recResponse, filesResponse] = await Promise.all([
      fetch(`${baseUrl}/v1/${owner}/recordings/${encoded}`, { signal, cache: 'no-store' }),
      fetch(`${baseUrl}/v1/${owner}/recordings/${encoded}/files`, { signal, cache: 'no-store' }),
    ])
    if (!recResponse.ok || !filesResponse.ok) {
      const status = !recResponse.ok ? recResponse.status : filesResponse.status
      throw new Error(status === 404 || status === 401 || status === 403 ? 'This route is private or unavailable.' : 'Could not load this route. Try again.')
    }
    const published = Recording.parse(await recResponse.json())
    const fileList = RecordingFileList.parse(await filesResponse.json())
    if (published.recordingId !== routeId || !published.keys) throw new Error('Published route identity mismatch')
    const files = fileList.files.map(routeFile).filter((file) => file !== undefined)
    const route: PublishedRoute = { owner, routeId, createdAt: 0, updatedAt: 0, files, keys: published.keys, ...(published.encryption ? { encryption: NO_ENCRYPTION } : {}) }
    assertRouteEncryption(route, route.files)
    const key = route.keys.find((k) => k.path === summaryPath(routeId))
    if (isPlain(route)) {
      // Plain recordings publish files without keys. The summary still matches its checksum.
      if (!published.summary || published.encryptedSummary !== undefined) throw new Error('Published summary is missing')
      const text = plainSummaryText(published.summary)
      if (!key || key.key !== undefined || (await sha256Base64Url(textEncoder.encode(text))) !== key.checksumSha256) throw new Error('Published summary is missing')
      route.summary = parseSummary(published.summary, routeId)
      route.plainSummary = text
    } else {
      if (!published.encryptedSummary) throw new Error('Published summary is missing')
      const encrypted = fromBase64Url(published.encryptedSummary)
      if (!key?.key || (await sha256Base64Url(encrypted)) !== key.checksumSha256) throw new Error('Published summary key is missing')
      const { header, ciphertext } = decodeEncryptedObject(encrypted)
      if (header.owner !== owner || header.path !== summaryPath(routeId)) throw new Error('Summary identity mismatch')
      const secret = await crypto.subtle.importKey('raw', fromBase64Url(key.key) as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['decrypt'])
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(header.iv) as Uint8Array<ArrayBuffer>, additionalData: textEncoder.encode(canonicalJSON(header)) }, secret, ciphertext as Uint8Array<ArrayBuffer>)
      route.summary = parseSummary(JSON.parse(textDecoder.decode(clear)), routeId)
    }
    route.createdAt = route.summary.startTime ?? 0
    return new PublishedRouteClient(baseUrl, route)
  }

  private file(path: string) {
    const file = this.filesByPath.get(path)
    const key = this.keysByPath.get(path)
    if (!file || !key || key.checksumSha256 !== file.checksumSha256) throw new Error('This file is not public.')
    // A file uses the route mode. Plain entries have no key; encrypted entries require one.
    if (isPlain(file) !== isPlain(this.route) || isPlain(file) !== (key.key === undefined)) throw new Error('This file is not public.')
    return { file, key: key.key === undefined ? undefined : fromBase64Url(key.key) }
  }

  private async presign(path: string, signal?: AbortSignal) {
    this.file(path)
    const response = await fetch(`${this.baseUrl}/v1/${this.route.owner}/downloads/presign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: [path] }),
      signal,
      cache: 'no-store',
    })
    if (!response.ok) throw new Error('This file is no longer public or is unavailable.')
    const [signed] = DownloadUrls.parse(await response.json()).urls
    if (!signed) throw new Error('This file is no longer public or is unavailable.')
    return signed
  }

  downloadRange: StorageClient['downloadRange'] = async ({ owner, path, offset, length, download, signal }) => {
    if (owner !== this.route.owner) throw new Error('Route owner mismatch')
    this.file(path)
    const signed = download ?? (await this.presign(path, signal))
    const response = await fetch(signed.url, { method: signed.method, headers: { ...signed.headers, range: `bytes=${offset}-${offset + length - 1}` }, signal })
    if (response.status !== 206) throw new Error('Storage did not return the requested video section.')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length !== length) throw new Error('Video section is incomplete.')
    return { bytes, download: signed }
  }

  cencKey = async (manifest: MediaManifest) => {
    const { key } = this.file(manifest.path)
    if (manifest.alg !== 'CENC-A256CTR' || !key || manifest.owner !== this.route.owner || key.length !== 32 || !(await verifyMediaManifest(manifest))) throw new Error('Invalid published media key')
    return { key, kid: fromBase64Url(manifest.kid) }
  }

  async downloadBytes(path: string, signal?: AbortSignal) {
    const { file, key } = this.file(path)
    if (file.name.endsWith('.mp4')) throw new Error('Use the player to view encrypted video.')
    const signed = await this.presign(path, signal)
    const fetchBytes = async () => {
      const response = await fetch(signed.url, { method: signed.method, headers: signed.headers, signal })
      if (!response.ok) throw new Error('File download failed.')
      return new Uint8Array(await response.arrayBuffer())
    }
    if (!key) {
      // Plain logs skip decryption and the persistent ciphertext cache.
      const bytes = await fetchBytes()
      if ((await sha256Base64Url(bytes)) !== file.checksumSha256) throw new Error('File checksum mismatch')
      return bytes
    }
    const isCachedLog = /\/[qr]log(?:\.|$)/.test(path)
    const encrypted = isCachedLog ? await encryptedLogCache.read(`${this.baseUrl}:${this.route.owner}:${path}`, file.checksumSha256, fetchBytes, signal) : await fetchBytes()
    // encryptedLogCache.read verifies file.checksumSha256 on both cache hits and misses.
    if (!isCachedLog && (await sha256Base64Url(encrypted)) !== file.checksumSha256) throw new Error('File checksum mismatch')
    const { header, ciphertext } = decodeEncryptedObject(encrypted)
    if (header.owner !== this.route.owner || header.path !== path) throw new Error('File identity mismatch')
    const imported = await crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['decrypt'])
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(header.iv) as Uint8Array<ArrayBuffer>, additionalData: textEncoder.encode(canonicalJSON(header)) }, imported, ciphertext as Uint8Array<ArrayBuffer>),
    )
  }
}
