import z from 'zod'
import {
  MediaManifest,
  NO_ENCRYPTION,
  PublishedFileKey,
  PublicationWrite,
  RecordingId,
  type RecordingFile,
  type RecordingSummary,
} from '@asiusai/api/schema'

// The storage contract is the shared API schema. The types below are the app's views of openpilot recordings.
export {
  AccessDocument,
  AccessDocumentUnsigned,
  AccessKey,
  CompleteUploadRequest,
  DATA_ENCRYPTION_MAGIC,
  DownloadRequest,
  DownloadUrls,
  EncryptedObjectHeader,
  Encryption,
  MAX_SUMMARY_BYTES,
  MediaFragment,
  MediaManifest,
  MediaManifestUnsigned,
  NO_ENCRYPTION,
  PresignedUrl,
  PresignUploadRequest,
  PublicationStatus,
  PublishedRecording,
  Recording,
  RecordingFile,
  RecordingFileList,
  RecordingId,
  RecordingList,
  RecordingSummary,
  STORAGE_PROTOCOL,
  StorageConfig,
  StorageStatus,
  summaryPath,
  UploadCompletion,
  WrappedAccessKey,
} from '@asiusai/api/schema'

/** openpilot drive values in `RecordingSummary.data` (openpilot system/loggerd/route_summary.py). */
const Location = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable()
export const RouteEvent = z
  .object({
    start: z.number().nonnegative(),
    end: z.number().nonnegative(),
    state: z.enum(['engaged', 'disengaged', 'alert']),
    alert: z.string().max(4096).optional(),
    severity: z.enum(['warning', 'critical']).optional(),
  })
  .refine((event) => event.end >= event.start)
export const RouteInfo = z.object({
  openpilotVersion: z.string().max(200).optional(),
  gitBranch: z.string().max(200).optional(),
  gitCommit: z.string().max(200).optional(),
  gitSrcCommit: z.string().max(200).optional(),
  gitRemote: z.string().max(200).optional(),
  deviceType: z.string().max(200).optional(),
  carFingerprint: z.string().max(200).optional(),
  carBrand: z.string().max(200).optional(),
})
export const OpenpilotData = z.object({
  distanceMeters: z.number().nonnegative().nullable().optional(),
  engagedSeconds: z.number().nonnegative().nullable().optional(),
  info: RouteInfo.optional(),
  startLocation: Location.optional(),
  endLocation: Location.optional(),
  coords: z
    .tuple([z.number().nonnegative(), z.number().min(-90).max(90), z.number().min(-180).max(180)])
    .array()
    .optional(),
  events: RouteEvent.array().optional(),
})

/** The app view of one recording summary. Other programs' recordings show only the common fields. */
export const RouteSummary = z.object({
  routeId: RecordingId,
  program: z.string().optional(),
  status: z.enum(['unfinished', 'complete', 'deleted']),
  startTime: z.number().int().nonnegative().nullable(),
  timeEstimated: z.boolean().optional(),
  durationSeconds: z.number().nonnegative().nullable().optional(),
  ...OpenpilotData.shape,
})
export type RouteSummary = z.infer<typeof RouteSummary>
export const RouteId = RecordingId
export type RouteId = string

/** Maps a stored summary to the app view. openpilot values come from `data`. */
export function routeSummary(summary: RecordingSummary): RouteSummary {
  const data = summary.program === 'openpilot' ? OpenpilotData.safeParse(summary.data ?? {}) : undefined
  return RouteSummary.parse({
    routeId: summary.recordingId,
    program: summary.program,
    status: summary.status === 'recording' ? 'unfinished' : summary.status,
    startTime: summary.startTime,
    timeEstimated: summary.timeEstimated,
    durationSeconds: summary.durationSeconds,
    ...(data?.success ? data.data : {}),
  })
}
export const deletedSummary = (routeId: string, startTime: number | null = null): RouteSummary => ({ routeId, status: 'deleted', startTime })

/** A file of an openpilot segment: `recordings/<id>/files/<segment>/<name>`. */
export const RouteFile = z.object({
  path: z.string().min(1).max(1024),
  segment: z.number().int().nonnegative().max(10_000),
  name: z.string().min(1).max(64),
  contentType: z.string().min(1).max(255),
  plaintextLength: z.number().int().nonnegative(),
  storedLength: z.number().int().nonnegative(),
  checksumSha256: z.string(),
  sourceSha256: z.string().optional(),
  uploadedAt: z.number().int().nonnegative().optional(),
  encryption: z.literal(NO_ENCRYPTION).optional(),
  media: MediaManifest.optional(),
})
export type RouteFile = z.infer<typeof RouteFile>
export const routeFilePath = (routeId: string, segment: number, name: string) => `recordings/${routeId}/files/${segment}/${name}`
/** The segment files of a recording. Files outside `<segment>/<name>` are not segment files. */
export function routeFile(file: RecordingFile): RouteFile | undefined {
  const match = /^(\d{1,5})\/([A-Za-z0-9._-]{1,64})$/.exec(file.file)
  if (!match) return undefined
  return { path: file.path, segment: Number(match[1]), name: match[2], contentType: file.contentType, plaintextLength: file.plaintextLength, storedLength: file.storedLength, checksumSha256: file.checksumSha256, sourceSha256: file.sourceSha256, uploadedAt: file.uploadedAt, encryption: file.encryption }
}

export const RouteState = z.object({
  owner: z.string(),
  routeId: RecordingId,
  summary: RouteSummary.optional(),
  encryptedSummary: z.string().optional(),
  /** The stored plain summary, for its checksum (the server stores the JSON text of this object). */
  plainSummary: z.string().optional(),
  encryption: z.literal(NO_ENCRYPTION).optional(),
  deleted: z.boolean().optional(),
  etag: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})
export type RouteState = z.infer<typeof RouteState>
export const RouteRecord = RouteState.extend({ files: RouteFile.array() })
export type RouteRecord = z.infer<typeof RouteRecord>
export const RouteListResponse = z.object({ owner: z.string(), routes: RouteState.array(), cursor: z.string().nullable().optional() })
export type RouteListResponse = z.infer<typeof RouteListResponse>
export const RouteFileKey = PublishedFileKey
export type RouteFileKey = z.infer<typeof PublishedFileKey>
export const RoutePublication = PublicationWrite
export type RoutePublication = z.infer<typeof PublicationWrite>
export const PublishedRoute = RouteRecord.extend({ keys: RouteFileKey.array() })
export type PublishedRoute = z.infer<typeof PublishedRoute>
