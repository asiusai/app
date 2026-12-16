import { summaryPath } from './route-path.ts'
import { encryptedLogCache } from './encrypted-log-cache.ts'
import { readMediaIndex, MEDIA_INDEX_BYTES } from './media-index.ts'
import { fromBase64Url, toBase64Url } from '../device/helpers.ts'
import { createAccessDocument, deriveCencKey, decryptObjectBytes, encryptObjectBytes, sha256Base64Url, updateAccessReaders, verifyAccessDocument, decodeEncryptedObject, unwrapAccessKey, type UnwrapKey } from './crypto.ts'
import {
  AccessDocument,
  CompleteUploadRequest,
  PresignDownloadBatchRequest,
  PresignDownloadRequest,
  PresignedUrl,
  PresignUploadRequest,
  type RouteFileKey,
  RoutePublication,
  RouteListResponse,
  SummaryPage,
  RouteSummary,
  RouteState,
  RouteRecord,
  RouteFile,
  MediaManifest,
  UploadCompletionResponse,
  StorageStatus,
  NO_ENCRYPTION,
} from './schema.ts'
import { canonicalJSON as stableBody } from './crypto.ts'
import type { StorageIdentity, StorageReader } from './key-wrap.ts'
import { signIdentity } from '../device/session.ts'
import { STORAGE_PROTOCOL } from '../protocols.ts'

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

const boundFetch = (fetchImpl: FetchLike = fetch): FetchLike => {
  return (input, init) => fetchImpl(input, init)
}

const bytesFromResponse = async (response: Response) => new Uint8Array(await response.arrayBuffer())

const responseError = async (response: Response) => {
  const text = await response.text()
  try {
    const json = JSON.parse(text)
    return new Error(json.error ?? `${response.status} ${response.statusText}`)
  } catch {
    return new Error(text || `${response.status} ${response.statusText}`)
  }
}

const base = (baseUrl: string) => baseUrl.replace(/\/$/, '')

// Plain summaries and recordings carry readable `encryption: none` metadata. Missing metadata means encrypted.
export const isPlain = (value: { encryption?: string }) => value.encryption === NO_ENCRYPTION

// A route has one encryption mode. Reject inventories that mix modes instead of reading files in the other mode.
export const assertRouteEncryption = (route: { encryption?: string }, files: { encryption?: string }[]) => {
  if (files.some((file) => isPlain(file) !== isPlain(route))) throw new Error('Recording encryption does not match the route.')
}

// The plain summary bytes are the checksum source for publication. Never re-encode them.
export const parsePlainSummary = (text: string, routeId: string) => {
  const summary = RouteSummary.parse(JSON.parse(text))
  if (summary.routeId !== routeId) throw new Error('Summary identity mismatch')
  return summary
}

export class StorageClient {
  public readonly publicKey: string
  protected readonly fetchImpl: FetchLike
  private readonly summaries = new Map<string, { etag: string; summary: RouteSummary }>()

  static create = async (options: CreateStorageClientOptions) => new StorageClient(options)

  constructor(protected readonly options: StorageClientOptions) {
    this.publicKey = options.publicKey
    this.fetchImpl = boundFetch(options.fetch)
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

  getAccess = async (owner = this.publicKey) => AccessDocument.parse(await this.request('GET', `/v1/${owner}/access`))

  putAccess = async (access: AccessDocument) => AccessDocument.parse(await this.request('PUT', `/v1/${access.owner}/access`, access))

  getStorageStatus = async (owner = this.publicKey) => StorageStatus.parse(await this.request('GET', `/v1/${owner}/storage`))

  setRoutePreserved = async (owner: string, routeId: string, preserved: boolean) => this.request<{ preserved: boolean }>('PUT', `/v1/${owner}/routes/${encodeURIComponent(routeId)}/preservation`, { preserved })

  listRoutes = async (owner = this.publicKey, cursor?: string) => {
    const page = SummaryPage.parse(await this.request('GET', `/v1/${owner}/routes?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`))
    const access = await this.getAccess(owner)
    const routes = await Promise.all(
      page.entries.map(async (entry) => {
        if (entry.expired && entry.routeId) {
          return { v: STORAGE_PROTOCOL, owner, routeId: entry.routeId, summary: { version: 1, routeId: entry.routeId, status: 'deleted', startTime: null }, etag: entry.etag, createdAt: 0, updatedAt: entry.updatedAt }
        }
        const key = `${owner}/${entry.path}`
        const cached = this.summaries.get(key)
        let summary =
          cached?.etag === entry.etag
            ? cached.summary
            : isPlain(entry) && entry.routeId
              ? parsePlainSummary(await this.downloadText(owner, entry.path), entry.routeId)
              : RouteSummary.parse(JSON.parse(new TextDecoder().decode(await this.downloadBytes({ owner, path: entry.path, access }))))
        if (summaryPath(summary.routeId) !== entry.path) throw new Error('Summary identity mismatch')
        if (entry.deleted) summary = { version: 1, routeId: summary.routeId, status: 'deleted', startTime: summary.startTime }
        this.summaries.delete(key)
        this.summaries.set(key, { etag: entry.etag, summary })
        if (this.summaries.size > 200) this.summaries.delete(this.summaries.keys().next().value!)
        return { v: STORAGE_PROTOCOL, owner, routeId: summary.routeId, summary, etag: entry.etag, createdAt: summary.startTime ?? 0, updatedAt: entry.updatedAt, ...(isPlain(entry) ? { encryption: NO_ENCRYPTION } : {}) }
      }),
    )
    return RouteListResponse.parse({ owner, routes, cursor: page.cursor })
  }

  listRouteFiles = async (owner: string, routeId: string) => {
    const files: RouteFile[] = []
    let cursor: string | undefined
    do {
      const page = await this.request<{ files: unknown[]; cursor?: string }>('GET', `/v1/${owner}/routes/${encodeURIComponent(routeId)}/files${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)
      files.push(...page.files.map((file) => RouteFile.parse(file)))
      cursor = page.cursor
    } while (cursor)
    return files
  }

  getRouteState = async (owner: string, routeId: string) => {
    const route = RouteState.parse(await this.request('GET', `/v1/${owner}/routes/${encodeURIComponent(routeId)}`))
    if (route.deleted && !route.encryptedSummary && !route.plainSummary) {
      route.summary = { version: 1, routeId, status: 'deleted', startTime: null }
      return route
    }
    if (isPlain(route) !== (route.plainSummary !== undefined) || (route.plainSummary !== undefined && route.encryptedSummary !== undefined)) throw new Error('Summary encryption mismatch')
    if (route.plainSummary !== undefined) {
      route.summary = parsePlainSummary(route.plainSummary, routeId)
      if (route.deleted) route.summary = { version: 1, routeId, status: 'deleted', startTime: route.summary.startTime }
      route.createdAt = route.summary.startTime ?? 0
      return route
    }
    const decrypted = await decryptObjectBytes({ encrypted: fromBase64Url(route.encryptedSummary!), access: await this.getAccess(owner), unwrapKey: this.options.security.unwrapKey })
    if (decrypted.header.path !== summaryPath(routeId)) throw new Error('Summary path mismatch')
    route.summary = RouteSummary.parse(JSON.parse(new TextDecoder().decode(decrypted.plaintext)))
    if (route.summary.routeId !== routeId) throw new Error('Summary identity mismatch')
    if (route.deleted) route.summary = { version: 1, routeId, status: 'deleted', startTime: route.summary.startTime }
    route.createdAt = route.summary.startTime ?? 0
    return route
  }

  getRoute = async (owner: string, routeId: string) => {
    const [state, files] = await Promise.all([this.getRouteState(owner, routeId), this.listRouteFiles(owner, routeId)])
    assertRouteEncryption(state, files)
    return { ...state, files }
  }

  // Devices with StorageEncryption off upload plain summaries. This method serves tests and tools.
  putPlainSummary = async (summary: RouteSummary, etag?: string) => this.request<{ etag: string }>('PUT', `/v1/${this.publicKey}/routes/${summary.routeId}`, { summary, etag })

  putSummary = async (summary: RouteSummary, etag?: string) => {
    const encrypted = await encryptObjectBytes({
      owner: this.publicKey,
      path: summaryPath(summary.routeId),
      plaintext: new TextEncoder().encode(JSON.stringify(summary)),
      access: await this.getAccess(),
      unwrapKey: this.options.security.unwrapKey,
    })
    return this.request<{ etag: string }>('PUT', `/v1/${this.publicKey}/routes/${summary.routeId}`, { encrypted: toBase64Url(encrypted), etag })
  }
  deleteRoute = async (route: RouteRecord) => this.request('DELETE', `/v1/${route.owner}/routes/${route.routeId}`, await this.deletionRequest(route))

  deletionRequest = async (route: RouteRecord) => {
    const summary = { version: 1, routeId: route.routeId, status: 'deleted', startTime: route.summary?.startTime ?? null }
    // A plain route keeps a plain tombstone. The server rejects a change of encryption mode.
    if (isPlain(route)) return { summary, etag: route.etag }
    const encrypted = await encryptObjectBytes({
      owner: route.owner,
      path: summaryPath(route.routeId),
      plaintext: new TextEncoder().encode(JSON.stringify(summary)),
      access: await this.getAccess(route.owner),
      unwrapKey: this.options.security.unwrapKey,
    })
    return { encrypted: toBase64Url(encrypted), etag: route.etag }
  }

  mediaIndex = async (owner: string, path: string) => readMediaIndex((await this.downloadRange({ owner, path, offset: 0, length: MEDIA_INDEX_BYTES })).bytes, owner, path)

  getRoutePublication = async (owner: string, routeId: string) => this.request<{ enabled: boolean; fileCount: number; canManage: boolean }>('GET', `/v1/${owner}/routes/${encodeURIComponent(routeId)}/public`)

  setRoutePublication = async (owner: string, routeId: string, publication: RoutePublication) =>
    this.request<{ enabled: boolean; fileCount: number }>('PUT', `/v1/${owner}/routes/${encodeURIComponent(routeId)}/public`, RoutePublication.parse(publication))

  // Publish only derived file keys. The device folder key never leaves this client.
  // One batch request signs every file's URL. Files load 8 at a time, and each folder key
  // unwraps once: one file after another took about 15 s for an 11-minute route.
  routePublicationKeys = async (owner: string, route: RouteRecord): Promise<RouteFileKey[]> => {
    if (route.owner !== owner) throw new Error('route owner mismatch')
    assertRouteEncryption(route, route.files)
    if (isPlain(route)) {
      // Plain files need no keys. Publication still binds each path to its current checksum.
      const summaryFile = { path: summaryPath(route.routeId), checksumSha256: await sha256Base64Url(new TextEncoder().encode(route.plainSummary!)), uploadedAt: 1 }
      return [...route.files, summaryFile].filter((file) => file.uploadedAt).map((file) => ({ path: file.path, checksumSha256: file.checksumSha256 }))
    }
    const access = await this.getAccess(owner)
    const folderKeys = new Map<string, Promise<Uint8Array>>()
    const unwrapKey: typeof this.options.security.unwrapKey = (document, keyId) => {
      let key = folderKeys.get(keyId)
      if (!key) {
        key = this.options.security.unwrapKey(document, keyId)
        folderKeys.set(keyId, key)
      }
      return key
    }
    const summaryBytes = fromBase64Url(route.encryptedSummary!)
    const summaryFile = { path: summaryPath(route.routeId), encryptedLength: summaryBytes.length, checksumSha256: await sha256Base64Url(summaryBytes), uploadedAt: 1, name: 'summary.json' }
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
      const bytes = file.path === summaryFile.path ? summaryBytes : (await this.downloadRange({ owner, path: file.path, offset: 0, length: Math.min(4096, file.encryptedLength), download: signed.get(file.path) })).bytes
      const { header } = decodeEncryptedObject(bytes)
      if (header.owner !== owner || header.path !== file.path) throw new Error('route file identity mismatch')
      const imported = await crypto.subtle.importKey('raw', (await unwrapKey(access, header.keyId)) as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(`asius-data-object-v1:${owner}:${header.keyId}`), info: new TextEncoder().encode(file.path) }, imported, 256))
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

  cencKey = async (manifest: MediaManifest, access?: AccessDocument) => deriveCencKey({ manifest, access: access ?? (await this.getAccess(manifest.owner)), unwrapKey: this.options.security.unwrapKey })

  presignUpload = async (owner: string, request: PresignUploadRequest) => PresignedUrl.parse(await this.request('POST', `/v1/${owner}/uploads`, PresignUploadRequest.parse(request)))

  completeUpload = async (owner: string, request: CompleteUploadRequest) => UploadCompletionResponse.parse(await this.request('POST', `/v1/${owner}/uploads/complete`, CompleteUploadRequest.parse(request)))

  presignDownload = async (owner: string, request: PresignDownloadRequest) => PresignedUrl.parse(await this.request('POST', `/v1/${owner}/downloads`, PresignDownloadRequest.parse(request)))

  presignDownloadBatch = async (owner: string, request: PresignDownloadBatchRequest) => {
    const response = (await this.request('POST', `/v1/${owner}/downloads/batch`, PresignDownloadBatchRequest.parse(request))) as { urls: unknown[] }
    return response.urls.map((url) => PresignedUrl.parse(url))
  }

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

  private downloadText = async (owner: string, path: string) => {
    const download = await this.presignDownload(owner, { path })
    const response = await this.fetchImpl(download.url, { method: download.method, headers: download.headers, cache: 'no-store' })
    if (!response.ok) throw await responseError(response)
    return response.text()
  }

  downloadBytes = async ({ owner, path, access, signal, checksumSha256, encryption }: { owner: string; path: string; access?: AccessDocument; signal?: AbortSignal; checksumSha256?: string; encryption?: RouteFile['encryption'] }) => {
    if (encryption === NO_ENCRYPTION) {
      // Plain logs skip decryption and the persistent ciphertext cache, but still verify the listed checksum.
      if (!checksumSha256) throw new Error('Plain files require a checksum')
      return this.downloadPlain(owner, path, checksumSha256, signal)
    }
    signal?.throwIfAborted()
    const accessDocument = access ?? (await this.getAccess(owner))
    if (!(await verifyAccessDocument(accessDocument))) throw new Error('invalid access document')

    signal?.throwIfAborted()
    const download = await this.presignDownload(owner, { path })
    signal?.throwIfAborted()
    const fetchBytes = async () => {
      const response = await this.fetchImpl(download.url, { method: download.method, headers: download.headers, cache: 'no-store', signal })
      if (!response.ok) throw await responseError(response)
      return path.startsWith('summaries/') ? fromBase64Url(await response.text()) : await bytesFromResponse(response)
    }
    const encrypted = checksumSha256 && /\/[qr]log(?:\.|$)/.test(path) ? await encryptedLogCache.read(`${this.options.baseUrl}:${owner}:${path}`, checksumSha256, fetchBytes, signal) : await fetchBytes()
    signal?.throwIfAborted()
    const decrypted = await decryptObjectBytes({ encrypted, access: accessDocument, unwrapKey: this.options.security.unwrapKey })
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
        const proof = {
          v: STORAGE_PROTOCOL,
          scope: 'asius-storage-request-pq-v1',
          identity: options.identity.publicKey,
          signingKey: options.identity.signingPublicKey,
          method,
          path,
          bodyHash: await sha256Base64Url(body ?? ''),
          timestamp: Math.floor(Date.now() / 1000),
        }
        const signature = toBase64Url(await signIdentity(options.identity, new TextEncoder().encode(stableBody(proof))))
        const authorization = `Data ${toBase64Url(new TextEncoder().encode(stableBody({ ...proof, signature })))}`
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
      if (error instanceof Error && !error.message.includes('404') && !error.message.includes('not found')) throw error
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
    if (!(await verifyAccessDocument(accessDocument))) throw new Error('invalid access document')

    const encrypted = plain ? bytes : await encryptObjectBytes({ owner, path, plaintext: bytes, access: accessDocument, unwrapKey: this.options.security.unwrapKey })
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
    if (path.startsWith('routes/')) await this.completeUpload(owner, { path, checksumSha256 })

    return upload
  }
}
