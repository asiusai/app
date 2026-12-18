import { DownloadRequest, PublicationStatus, StorageStatus, summaryPath, type AccessDocument, type Recording } from '../storage/schema.ts'
import type { ErrorCode } from '@asiusai/api/schema'
import { demoAssetUrl } from './asset.ts'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoRecording } from './recording.ts'

/** The demo device's storage origin. Requests to it never leave the app. */
export const DEMO_STORAGE_ORIGIN = 'https://storage.demo.invalid'
const OBJECTS = '/objects/'
const ROUTE = demoRecording.routeId
const SUMMARY = summaryPath(ROUTE)

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const STATUS: Partial<Record<ErrorCode, number>> = { bad_request: 400, forbidden: 403, not_found: 404, precondition_failed: 412, recording_deleted: 410 }
const failure = (code: ErrorCode, message: string, details: { etag?: string } = {}) => json({ error: { code, message, ...details } }, STATUS[code] ?? 400)
const requestUrl = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : String(input), globalThis.location?.href)

/**
 * The Asius API and storage server, as far as they concern the demo device. Like the device, they keep
 * their state in memory. They answer with the stored demo recording (`recording.ts`) and its objects.
 */
export class DemoCloud {
  /** Uploaded recording files. The device adds a file when its upload completes. */
  readonly uploaded = new Set(demoRecording.files.filter((file) => file.file !== '0/fcamera.mp4').map((file) => file.path))
  private recording: Recording = structuredClone(demoRecording.recording)
  private preserved = new Set<string>()
  private objects = new Map<string, Promise<ArrayBuffer>>()
  constructor(
    /** Loads the stored objects. It must not be the intercepted fetch. */
    private fetchAsset: (input: string, init?: RequestInit) => Promise<Response>,
    /** The device's current access document. The stored one grants the recording keys to the device only. */
    private access: () => Promise<AccessDocument> = async () => demoRecording.access,
    private now = () => Date.now(),
  ) {}

  get deleted() {
    return this.recording.deleted
  }

  /** Answers unauthenticated requests: the device's API records and its stored objects. Returns undefined for other requests. */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> | undefined {
    const url = requestUrl(input)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (url.origin === DEMO_STORAGE_ORIGIN) {
      if (!url.pathname.startsWith(OBJECTS) || method !== 'GET') return Promise.resolve(failure('not_found', 'Not found'))
      const range = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('range')
      return this.object(decodeURIComponent(url.pathname.slice(OBJECTS.length)), range, init?.signal ?? undefined)
    }
    const prefix = `/v1/devices/${DEMO_DEVICE_PUBLIC_KEY}/`
    if (!url.pathname.startsWith(prefix)) return
    const name = url.pathname.slice(prefix.length)
    // The demo device counts as registered. Its storage pointer names the demo storage.
    if (method === 'GET' && name === 'registration') return Promise.resolve(json({ registered: true }))
    if (method === 'GET' && name === 'storage') return Promise.resolve(json({ storage: DEMO_STORAGE_ORIGIN }))
    return Promise.resolve(failure('not_found', 'Not found'))
  }

  private status() {
    const usedBytes = demoRecording.files.filter((file) => this.uploaded.has(file.path)).reduce((sum, file) => sum + file.storedLength, 0)
    return StorageStatus.parse({ ...demoRecording.status, usedBytes, preserved: [...this.preserved] })
  }

  /** A signed storage request (`/v1/<owner>/...`). The demo storage holds only the demo device's recordings. */
  async storage(method: string, path: string, body?: string): Promise<Response> {
    const url = new URL(path, DEMO_STORAGE_ORIGIN)
    const [version, owner, ...rest] = url.pathname.slice(1).split('/').map(decodeURIComponent)
    if (version !== 'v1' || owner !== DEMO_DEVICE_PUBLIC_KEY) return failure('forbidden', 'The demo storage holds only the demo device')
    const value = body ? JSON.parse(body) : undefined
    const route = rest[0] === 'recordings' && rest[1] === ROUTE
    const sub = route ? rest.slice(2).join('/') : undefined
    const request = `${method} ${route ? `recording${sub ? `/${sub}` : ''}` : rest.join('/')}`
    switch (request) {
      case 'GET recordings': {
        const { summary: _summary, encryptedSummary: _encrypted, ...entry } = this.recording
        return json({ recordings: [entry], cursor: null })
      }
      case 'GET recording':
        return json(this.recording)
      case 'GET recording/files':
        return json({ files: this.deleted ? [] : demoRecording.files.filter((file) => this.uploaded.has(file.path)), cursor: null })
      case 'GET storage':
        return json(this.status())
      case 'GET access':
        return json(await this.access())
      case 'PUT recording/preservation':
        if (typeof value?.preserved !== 'boolean') return failure('bad_request', 'Invalid preservation')
        if (value.preserved) this.preserved.add(ROUTE)
        else this.preserved.delete(ROUTE)
        return json(this.status())
      case 'GET recording/publication':
        return json(PublicationStatus.parse({ enabled: false, fileCount: 0, canManage: true }))
      case 'PUT recording/publication':
        return failure('forbidden', 'The demo device cannot publish recordings.')
      case 'DELETE recording': {
        if (this.deleted) return failure('recording_deleted', 'Recording is deleted')
        if (value?.etag !== this.recording.etag) return failure('precondition_failed', 'Summary changed', { etag: this.recording.etag })
        // The app sends the tombstone summary encrypted with the recording key, as for every encrypted recording.
        if (typeof value?.encrypted !== 'string') return failure('bad_request', 'The recording is stored encrypted')
        const etag = crypto.randomUUID().replaceAll('-', '')
        this.recording = { ...this.recording, encryptedSummary: value.encrypted, deleted: true, etag, updatedAt: this.now() }
        this.uploaded.clear()
        this.preserved.delete(ROUTE)
        return json({ etag })
      }
      case 'POST downloads/presign': {
        const { paths, expiresIn } = DownloadRequest.parse(value)
        const missing = paths.find((file) => !this.stored(file))
        if (missing) return failure('not_found', `${missing} is not stored`)
        const expiresAt = this.now() + (expiresIn ?? 900) * 1000
        return json({ urls: paths.map((file) => ({ method: 'GET', url: `${DEMO_STORAGE_ORIGIN}${OBJECTS}${encodeURIComponent(file)}`, headers: {}, expiresAt, path: file })) })
      }
    }
    return failure('not_found', 'Not found')
  }

  private stored(path: string) {
    return path === SUMMARY || this.uploaded.has(path)
  }

  private async object(path: string, range: string | null, signal?: AbortSignal): Promise<Response> {
    if (!this.stored(path)) return failure('not_found', 'Not found')
    // A deleted recording's summary object is the tombstone the app sent.
    if (path === SUMMARY && this.deleted) return new Response(this.recording.encryptedSummary)
    const response = await this.fetchAsset(demoAssetUrl(`/demo/${path}`), { credentials: 'omit', signal, headers: range ? { range } : {} })
    if (!range || response.status === 206 || !response.ok) return response
    // Some static hosts ignore ranges. Keep the object and answer the range from it.
    const cached = this.objects.get(path)
    if (cached) void response.body?.cancel()
    else this.objects.set(path, response.arrayBuffer())
    const data = await this.objects.get(path)!
    const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(range) ?? []
    const first = Number(start ?? 0)
    const last = Math.min(data.byteLength - 1, end ? Number(end) : data.byteLength - 1)
    if (!start || first > last) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.byteLength}` } })
    return new Response(data.slice(first, last + 1), { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': `bytes ${first}-${last}/${data.byteLength}` } })
  }
}
