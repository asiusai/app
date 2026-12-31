import { encryptedLogCache } from './encrypted-log-cache.ts'
import { readMediaIndex, MEDIA_INDEX_BYTES } from './media-index.ts'
import { fromBase64Url, toBase64Url } from '../device/helpers.ts'
import { createAccessDocument, deriveCencKey, decryptObjectBytes, encryptObjectBytes, sha256Base64Url, updateAccessReaders, verifyAccessDocument, decodeEncryptedObject, unwrapAccessKey, type UnwrapKey } from './crypto.ts'
import {
  AccessDocument,
  CompleteUploadRequest,
  DownloadRequest,
  DownloadUrls,
  PresignedUrl,
  PresignUploadRequest,
  PublicationStatus,
  Recording,
  RecordingFileList,
  RecordingList,
  RecordingSummary,
  type RouteFileKey,
  RoutePublication,
  RouteListResponse,
  type RouteState,
  type RouteRecord,
  type RouteFile,
  type MediaManifest,
  UploadCompletion,
  StorageStatus,
  NO_ENCRYPTION,
  deletedSummary,
  routeFile,
  routeSummary,
  summaryPath,
} from './schema.ts'
import { canonicalJSON as stableBody } from './crypto.ts'
import type { StorageIdentity, StorageReader } from './key-wrap.ts'
import { ErrorBody, type ErrorCode, signRequest } from '@asiusai/api/schema'
import { signIdentity } from '../device/session.ts'

export type StorageClientOptions = {
  baseUrl: string
  security: StorageSecurity
  publicKey: string
  fetch?: FetchLike
}

export type StorageSecurity = {
  request(method: string, path: string, body?: string): Promise<Response>
  unwrapKey: UnwrapKey
}
export type CreateStorageClientOptions = StorageClientOptions

export type PutAccessOptions = {
  readers?: StorageReader[]
  authorizedApps?: string[]
  access?: AccessDocument
  rotateActiveKey?: boolean
}

type FetchLike = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => ReturnType<typeof fetch>

const jsonHeaders = { 'content-type': 'application/json' }
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const ACCESS_CACHE_TTL_MS = 15_000

const boundFetch = (fetchImpl: FetchLike = fetch): FetchLike => {
  return (input, init) => fetchImpl(input, init)
}

const bytesFromResponse = async (response: Response) => new Uint8Array(await response.arrayBuffer())

/** A failed storage request. Match `code` only (API schema/errors.ts); the message is for logs. */
export class StorageRequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export const responseError = async (response: Response) => {
  try {
    const { error } = ErrorBody.parse(await response.json())
    return new StorageRequestError(error.code, response.status, error.message)
  } catch {
    return new StorageRequestError('internal', response.status, `Storage request failed (${response.status})`)
  }
}

const base = (baseUrl: string) => baseUrl.replace(/\/$/, '')

// Plain summaries and recordings carry readable `encryption: none` metadata. Missing metadata means encrypted.
export const isPlain = (value: { encryption?: string }) => value.encryption === NO_ENCRYPTION

// A recording has one encryption mode. Reject inventories that mix modes instead of reading files in the other mode.
export const assertRouteEncryption = (route: { encryption?: string }, files: { encryption?: string }[]) => {
  if (files.some((file) => isPlain(file) !== isPlain(route))) throw new Error('Recording encryption does not match the route.')
}

/** A stored summary as the app view. The recording ID must match. */
export const parseSummary = (value: unknown, routeId: string) => {
  const summary = RecordingSummary.parse(value)
  if (summary.recordingId !== routeId) throw new Error('Summary identity mismatch')
  return routeSummary(summary)
}
// The server stores a plain summary as the JSON text of the summary object. JSON text of the parsed object is the same bytes.
export const plainSummaryText = (summary: RecordingSummary) => JSON.stringify(summary)

export class StorageClient {
  public readonly publicKey: string
  protected readonly fetchImpl: FetchLike
  private readonly summaries = new Map<string, { etag: string; route: RouteState }>()
  private readonly verifiedAccess = new WeakSet<AccessDocument>()
  private readonly accessCache = new Map<string, { promise: Promise<AccessDocument>; expiresAt: number }>()
  private readonly folderKeys = new Map<string, Promise<Uint8Array>>()

  static create = async (options: CreateStorageClientOptions) => new StorageClient(options)

  constructor(protected readonly options: StorageClientOptions) {
    this.publicKey = options.publicKey
    this.fetchImpl = boundFetch(options.fetch)
  }

  protected verifyAccessOnce = async (access: AccessDocument) => {
    if (this.verifiedAccess.has(access)) return
    if (!(await verifyAccessDocument(access))) throw new Error('invalid access document')
    this.verifiedAccess.add(access)
  }

  protected cachedUnwrapKey: UnwrapKey = (document, keyId) => {
    const cacheKey = `${document.owner}:${document.version}:${document.signature}:${keyId}`
    let pending = this.folderKeys.get(cacheKey)
    if (!pending) {
      pending = this.options.security.unwrapKey(document, keyId).catch((error) => {
        if (this.folderKeys.get(cacheKey) === pending) this.folderKeys.delete(cacheKey)
        throw error
      })
      if (this.folderKeys.size > 64) this.folderKeys.delete(this.folderKeys.keys().next().value!)
      this.folderKeys.set(cacheKey, pending)
    }
    return pending
  }

  protected url(path: string) {
    return `${base(this.options.baseUrl)}${path}`
  }

  protected request = async <T>(method: string, path: string, body?: unknown) => {
    const encodedBody = body === undefined ? '' : stableBody(body)
    const response = await this.options.security.request(method, path, body === undefined ? undefined : encodedBody)

    if (!response.ok) throw await responseError(response)
    return (await response.json()) as T
  }

  private recordingPath = (owner: string, routeId: string, suffix = '') => `/v1/${owner}/recordings/${encodeURIComponent(routeId)}${suffix}`

  getAccess = (owner = this.publicKey) => {
    const now = Date.now()
    const cached = this.accessCache.get(owner)
    if (cached && cached.expiresAt > now) return cached.promise
    const pending = this.request('GET', `/v1/${owner}/access`)
      .then((value) => AccessDocument.parse(value))
      .catch((error) => {
        if (this.accessCache.get(owner)?.promise === pending) this.accessCache.delete(owner)
        throw error
      })
    if (this.accessCache.size >= 32) this.accessCache.delete(this.accessCache.keys().next().value!)
    this.accessCache.set(owner, { promise: pending, expiresAt: now + ACCESS_CACHE_TTL_MS })
    return pending
  }

  putAccess = async (access: AccessDocument) => {
    this.accessCache.delete(access.owner)
    const saved = AccessDocument.parse(await this.request('PUT', `/v1/${access.owner}/access`, access))
    this.accessCache.set(access.owner, { promise: Promise.resolve(saved), expiresAt: Date.now() + ACCESS_CACHE_TTL_MS })
    return saved
  }

  getStorageStatus = async (owner = this.publicKey) => StorageStatus.parse(await this.request('GET', `/v1/${owner}/storage`))

  setRoutePreserved = async (owner: string, routeId: string, preserved: boolean) => StorageStatus.parse(await this.request('PUT', this.recordingPath(owner, routeId, '/preservation'), { preserved }))

  /** One page of recordings, newest first. Summaries are cached by ETag. */
  listRoutes = async (owner = this.publicKey, cursor?: string) => {
    const page = RecordingList.parse(await this.request('GET', `/v1/${owner}/recordings?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`))
    const uncached = page.recordings.filter((entry) => !entry.expired && this.summaries.get(`${owner}/${entry.recordingId}`)?.route.etag !== entry.etag)
    const needAccess = uncached.some((entry) => !entry.encryption)
    const [access, presigned] = await Promise.all([
      needAccess ? this.getAccess(owner) : Promise.resolve(undefined),
      uncached.length ? this.presignDownloadBatch(owner, { paths: uncached.map((entry) => summaryPath(entry.recordingId)) }) : Promise.resolve([]),
    ])
    if (access) await this.verifyAccessOnce(access)
    const signedByPath = new Map<string, PresignedUrl>()
    uncached.forEach((entry, index) => {
      if (presigned[index]) signedByPath.set(summaryPath(entry.recordingId), presigned[index])
    })
    const routes = await Promise.all(
      page.recordings.map(async (entry): Promise<RouteState> => {
        const base = { owner, routeId: entry.recordingId, etag: entry.etag, createdAt: entry.createdAt, updatedAt: entry.updatedAt, deleted: entry.deleted, ...(entry.encryption ? { encryption: NO_ENCRYPTION } : {}) } as const
        if (entry.expired) return { ...base, summary: deletedSummary(entry.recordingId) }
        const key = `${owner}/${entry.recordingId}`
        const cached = this.summaries.get(key)
        if (cached?.route.etag === entry.etag) return cached.route
        const path = summaryPath(entry.recordingId)
        const download = signedByPath.get(path)
        let route: RouteState
        if (entry.encryption) {
          const text = await this.downloadText(owner, path, download)
          route = { ...base, summary: parseSummary(JSON.parse(text), entry.recordingId), plainSummary: text }
        } else {
          const plaintext = await this.downloadBytes({ owner, path, access, download })
          route = { ...base, summary: parseSummary(JSON.parse(textDecoder.decode(plaintext)), entry.recordingId) }
        }
        if (entry.deleted) route.summary = deletedSummary(entry.recordingId, route.summary?.startTime ?? null)
        this.summaries.delete(key)
        this.summaries.set(key, { etag: entry.etag, route })
        if (this.summaries.size > 200) this.summaries.delete(this.summaries.keys().next().value!)
        return route
      }),
    )
    return RouteListResponse.parse({ owner, routes, cursor: page.cursor })
  }

  /** The segment files of a recording. */
  listRouteFiles = async (owner: string, routeId: string) => {
    const files: RouteFile[] = []
    let cursor: string | null = null
    do {
      const page: RecordingFileList = RecordingFileList.parse(await this.request('GET', this.recordingPath(owner, routeId, `/files?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)))
      for (const file of page.files) {
        const view = routeFile(file)
        if (view) files.push(view)
      }
      cursor = page.cursor
    } while (cursor)
    return files
  }

  getRouteState = async (owner: string, routeId: string): Promise<RouteState> => {
    const recording = Recording.parse(await this.request('GET', this.recordingPath(owner, routeId)))
    const base = { owner, routeId, etag: recording.etag, createdAt: recording.createdAt, updatedAt: recording.updatedAt, deleted: recording.deleted, ...(recording.encryption ? { encryption: NO_ENCRYPTION } : {}) } as const
    if (!recording.summary && !recording.encryptedSummary) return { ...base, summary: deletedSummary(routeId) }
    if (!!recording.encryption !== (recording.summary !== undefined)) throw new Error('Summary encryption mismatch')
    let route: RouteState
    if (recording.summary) {
      route = { ...base, summary: parseSummary(recording.summary, routeId), plainSummary: plainSummaryText(recording.summary) }
    } else {
      const decrypted = await decryptObjectBytes({ encrypted: fromBase64Url(recording.encryptedSummary!), access: await this.getAccess(owner), unwrapKey: this.cachedUnwrapKey })
      if (decrypted.header.path !== summaryPath(routeId)) throw new Error('Summary path mismatch')
      route = { ...base, summary: parseSummary(JSON.parse(textDecoder.decode(decrypted.plaintext)), routeId), encryptedSummary: recording.encryptedSummary }
    }
    if (recording.deleted) route.summary = deletedSummary(routeId, route.summary?.startTime ?? null)
    return route
  }

  getRoute = async (owner: string, routeId: string): Promise<RouteRecord> => {
    const [state, files] = await Promise.all([this.getRouteState(owner, routeId), this.listRouteFiles(owner, routeId)])
    assertRouteEncryption(state, files)
    return { ...state, files }
  }

  // Devices with StorageEncryption off upload plain summaries. This method serves tests and tools.
  putPlainSummary = async (summary: RecordingSummary, etag?: string) => this.request<{ etag: string }>('PUT', this.recordingPath(this.publicKey, summary.recordingId), { summary, etag })

  putSummary = async (summary: RecordingSummary, etag?: string) => {
    const encrypted = await encryptObjectBytes({
      owner: this.publicKey,
      path: summaryPath(summary.recordingId),
      plaintext: textEncoder.encode(JSON.stringify(summary)),
      access: await this.getAccess(),
      unwrapKey: this.cachedUnwrapKey,
    })
    return this.request<{ etag: string }>('PUT', this.recordingPath(this.publicKey, summary.recordingId), { encrypted: toBase64Url(encrypted), etag })
  }
  deleteRoute = async (route: RouteRecord) => this.request('DELETE', this.recordingPath(route.owner, route.routeId), await this.deletionRequest(route))

  /** A tombstone keeps the recording ID, the program, and the start time. */
  deletionRequest = async (route: RouteRecord) => {
    const summary: RecordingSummary = { v: 1, recordingId: route.routeId, program: route.summary?.program ?? 'openpilot', status: 'deleted', startTime: route.summary?.startTime ?? null }
    // A plain recording keeps a plain tombstone. The server rejects a change of encryption mode.
    if (isPlain(route)) return { summary, etag: route.etag }
    const encrypted = await encryptObjectBytes({
      owner: route.owner,
      path: summaryPath(route.routeId),
      plaintext: textEncoder.encode(JSON.stringify(summary)),
      access: await this.getAccess(route.owner),
      unwrapKey: this.cachedUnwrapKey,
    })
    return { encrypted: toBase64Url(encrypted), etag: route.etag }
  }

  mediaIndex = async (owner: string, path: string) => readMediaIndex((await this.downloadRange({ owner, path, offset: 0, length: MEDIA_INDEX_BYTES })).bytes, owner, path)

  getRoutePublication = async (owner: string, routeId: string) => PublicationStatus.parse(await this.request('GET', this.recordingPath(owner, routeId, '/publication')))

  setRoutePublication = async (owner: string, routeId: string, publication: RoutePublication) =>
    PublicationStatus.parse(await this.request('PUT', this.recordingPath(owner, routeId, '/publication'), RoutePublication.parse(publication)))

  // Publish only derived file keys. The device folder key never leaves this client.
  // One batch request signs every file's URL. Files load 8 at a time, and each folder key
  // unwraps once: one file after another took about 15 s for an 11-minute route.
  routePublicationKeys = async (owner: string, route: RouteRecord): Promise<RouteFileKey[]> => {
    if (route.owner !== owner) throw new Error('route owner mismatch')
    assertRouteEncryption(route, route.files)
    if (isPlain(route)) {
      // Plain files need no keys. Publication still binds each path to its current checksum.
      const summaryFile = { path: summaryPath(route.routeId), checksumSha256: await sha256Base64Url(textEncoder.encode(route.plainSummary!)), uploadedAt: 1 }
      return [...route.files, summaryFile].filter((file) => file.uploadedAt).map((file) => ({ path: file.path, checksumSha256: file.checksumSha256 }))
    }
    const access = await this.getAccess(owner)
    const unwrapKey = this.cachedUnwrapKey
    const summaryBytes = fromBase64Url(route.encryptedSummary!)
    const summaryFile = { path: summaryPath(route.routeId), storedLength: summaryBytes.length, checksumSha256: await sha256Base64Url(summaryBytes), uploadedAt: 1, name: 'summary.json' }
    const files = [...route.files, summaryFile].filter((file) => file.uploadedAt)
    const remote = files.filter((file) => file.path !== summaryFile.path)
    const signed = new Map<string, PresignedUrl>()
    for (let index = 0; index < remote.length; index += 100) {
      const batch = remote.slice(index, index + 100)
      const urls = await this.presignDownloadBatch(owner, { paths: batch.map((file) => file.path) })
      if (urls.length !== batch.length) throw new Error('storage returned the wrong number of download links')
      batch.forEach((file, position) => signed.set(file.path, urls[position]))
    }
    const keyFor = async (file: (typeof files)[number]) => {
      if (file.name.endsWith('.mp4')) {
        const index = await this.downloadRange({ owner, path: file.path, offset: 0, length: MEDIA_INDEX_BYTES, download: signed.get(file.path) })
        const manifest = await readMediaIndex(index.bytes, owner, file.path)
        if (!manifest) throw new Error('route file identity mismatch')
        return (await deriveCencKey({ manifest, access, unwrapKey })).key
      }
      const bytes = file.path === summaryFile.path ? summaryBytes : (await this.downloadRange({ owner, path: file.path, offset: 0, length: Math.min(4096, file.storedLength), download: signed.get(file.path) })).bytes
      const { header } = decodeEncryptedObject(bytes)
      if (header.owner !== owner || header.path !== file.path) throw new Error('route file identity mismatch')
      const imported = await crypto.subtle.importKey('raw', (await unwrapKey(access, header.keyId)) as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: textEncoder.encode(`asius-data-object-v1:${owner}:${header.keyId}`), info: textEncoder.encode(file.path) }, imported, 256))
    }
    const keys: RouteFileKey[] = new Array(files.length)
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(8, files.length) }, async () => {
        while (next < files.length) {
          const position = next++
          const file = files[position]
          keys[position] = { path: file.path, checksumSha256: file.checksumSha256, key: toBase64Url(await keyFor(file)) }
        }
      }),
    )
    return keys
  }

  cencKey = async (manifest: MediaManifest, access?: AccessDocument) => deriveCencKey({ manifest, access: access ?? (await this.getAccess(manifest.owner)), unwrapKey: this.cachedUnwrapKey })

  presignUpload = async (owner: string, request: PresignUploadRequest) => PresignedUrl.parse(await this.request('POST', `/v1/${owner}/uploads/presign`, PresignUploadRequest.parse(request)))

  completeUpload = async (owner: string, request: CompleteUploadRequest) => UploadCompletion.parse(await this.request('POST', `/v1/${owner}/uploads/complete`, CompleteUploadRequest.parse(request)))

  /** One download URL. A single file is a batch of one. */
  presignDownload = async (owner: string, request: { path: string; expiresIn?: number }) => (await this.presignDownloadBatch(owner, { paths: [request.path], expiresIn: request.expiresIn }))[0]!

  presignDownloadBatch = async (owner: string, request: DownloadRequest) => DownloadUrls.parse(await this.request('POST', `/v1/${owner}/downloads/presign`, DownloadRequest.parse(request))).urls

  downloadRange = async ({ owner, path, offset, length, download, signal }: { owner: string; path: string; offset: number; length: number; download?: PresignedUrl; signal?: AbortSignal }) => {
    const signed = download ?? (await this.presignDownload(owner, { path }))
    const response = await this.fetchImpl(signed.url, {
      method: signed.method,
      headers: { ...signed.headers, range: `bytes=${offset}-${offset + length - 1}` },
      cache: 'no-store',
      signal,
    })
    if (response.status !== 206) throw new Error(`object storage did not honor media range request (${response.status})`)
    const bytes = await bytesFromResponse(response)
    if (bytes.length !== length) throw new Error('media range response has the wrong length')
    return { bytes, download: signed }
  }

  // Read a plain object. Its checksum comes from the authorized file listing.
  private downloadPlain = async (owner: string, path: string, checksumSha256: string, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    const download = await this.presignDownload(owner, { path })
    signal?.throwIfAborted()
    const response = await this.fetchImpl(download.url, { method: download.method, headers: download.headers, cache: 'no-store', signal })
    if (!response.ok) throw await responseError(response)
    const bytes = await bytesFromResponse(response)
    if ((await sha256Base64Url(bytes)) !== checksumSha256) throw new Error('File checksum mismatch')
    return bytes
  }

  private downloadText = async (owner: string, path: string, presigned?: PresignedUrl) => {
    const download = presigned ?? (await this.presignDownload(owner, { path }))
    const response = await this.fetchImpl(download.url, { method: download.method, headers: download.headers, cache: 'no-store' })
    if (!response.ok) throw await responseError(response)
    return response.text()
  }

  downloadBytes = async ({ owner, path, access, download: presigned, signal, checksumSha256, encryption }: { owner: string; path: string; access?: AccessDocument; download?: PresignedUrl; signal?: AbortSignal; checksumSha256?: string; encryption?: RouteFile['encryption'] }) => {
    if (encryption === NO_ENCRYPTION) {
      // Plain logs skip decryption and the persistent ciphertext cache, but still verify the listed checksum.
      if (!checksumSha256) throw new Error('Plain files require a checksum')
      return this.downloadPlain(owner, path, checksumSha256, signal)
    }
    signal?.throwIfAborted()
    const accessDocument = access ?? (await this.getAccess(owner))
    await this.verifyAccessOnce(accessDocument)

    signal?.throwIfAborted()
    const download = presigned ?? (await this.presignDownload(owner, { path }))
    signal?.throwIfAborted()
    const fetchBytes = async () => {
      const response = await this.fetchImpl(download.url, { method: download.method, headers: download.headers, cache: 'no-store', signal })
      if (!response.ok) throw await responseError(response)
      return path.endsWith('/summary.json') ? fromBase64Url(await response.text()) : await bytesFromResponse(response)
    }
    const encrypted = checksumSha256 && /\/[qr]log(?:\.|$)/.test(path) ? await encryptedLogCache.read(`${this.options.baseUrl}:${owner}:${path}`, checksumSha256, fetchBytes, signal) : await fetchBytes()
    signal?.throwIfAborted()
    const decrypted = await decryptObjectBytes({ encrypted, access: accessDocument, unwrapKey: this.cachedUnwrapKey })
    signal?.throwIfAborted()
    if (decrypted.header.owner !== owner || decrypted.header.path !== path) throw new Error('decrypted object identity mismatch')

    return decrypted.plaintext
  }
}

export class StorageOwnerClient extends StorageClient {
  get storagePublicKey() {
    return this.identity.storagePublicKey
  }
  private constructor(
    options: StorageClientOptions,
    private readonly identity: StorageIdentity,
  ) {
    super(options)
  }
  static async createOwner(options: { baseUrl: string; identity: StorageIdentity; fetch?: FetchLike }) {
    const doFetch = boundFetch(options.fetch)
    const security: StorageSecurity = {
      unwrapKey: (document, keyId) => unwrapAccessKey({ document, keyId, identity: options.identity }),
      request: async (method, path, body) => {
        const signer = { identity: options.identity.publicKey, signingKey: options.identity.signingPublicKey, sign: (message: Uint8Array) => signIdentity(options.identity, message) }
        const authorization = await signRequest(signer, { aud: new URL(options.baseUrl).origin, method: method as 'GET', path, body: body ?? '' })
        return doFetch(`${base(options.baseUrl)}${path}`, { method, body, headers: { authorization, ...(body === undefined ? {} : jsonHeaders) }, redirect: 'error' })
      },
    }
    return new StorageOwnerClient({ ...options, publicKey: options.identity.publicKey, security }, options.identity)
  }
  createAccess = async (readers: StorageReader[] = [], authorizedApps: string[] = []) => this.putAccess(await createAccessDocument({ identity: this.identity, readers, authorizedApps }))

  updateAccess = async ({ readers = [], authorizedApps, access, rotateActiveKey = false }: PutAccessOptions = {}) => {
    const current = access ?? (await this.getAccess(this.publicKey))
    return this.putAccess(await updateAccessReaders({ identity: this.identity, document: current, readers, authorizedApps, rotateActiveKey }))
  }

  ensureAccess = async (readers: StorageReader[] = []) => {
    try {
      return await this.getAccess(this.publicKey)
    } catch (error) {
      if (!(error instanceof StorageRequestError) || error.code !== 'not_found') throw error
      return this.createAccess(readers)
    }
  }

  uploadBytes = async ({
    path,
    bytes,
    access,
    contentType = 'application/octet-stream',
    replaceChecksumSha256,
    plain = false,
  }: {
    path: string
    bytes: Uint8Array
    access?: AccessDocument
    contentType?: string
    replaceChecksumSha256?: string
    plain?: boolean
  }) => {
    const owner = this.publicKey
    const accessDocument = access ?? (await this.ensureAccess())
    await this.verifyAccessOnce(accessDocument)

    const encrypted = plain ? bytes : await encryptObjectBytes({ owner, path, plaintext: bytes, access: accessDocument, unwrapKey: this.cachedUnwrapKey })
    const checksumSha256 = await sha256Base64Url(encrypted)
    const upload = await this.presignUpload(owner, {
      path,
      contentType,
      contentLength: encrypted.length,
      plaintextLength: bytes.length,
      checksumSha256,
      replaceChecksumSha256,
      ...(plain ? { encryption: NO_ENCRYPTION } : {}),
    })
    const response = await this.fetchImpl(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: encrypted as Uint8Array<ArrayBuffer>,
    })
    if (!response.ok) throw await responseError(response)
    if (path.includes('/files/')) await this.completeUpload(owner, { path, checksumSha256 })

    return upload
  }
}
