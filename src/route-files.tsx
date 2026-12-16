import { Check, Download, FileText, Film, LoaderCircle, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { routeFilePath, type RouteFile } from './storage/schema.ts'
import { parseRouteLog } from './route-log-client.ts'
import type { RouteLog } from './route-log.ts'
import { Button } from './ui.tsx'

export type RouteBrowserFile = { path: string; name: string; segment: number; size: number; expected?: boolean; bundled?: boolean; storage?: RouteFile }
export const routeFiles = (storage: RouteFile[] = [], routeId?: string): RouteBrowserFile[] => {
  const files = new Map<string, RouteBrowserFile>()
  for (const file of storage) files.set(file.path, { path: file.path, name: file.name, segment: file.segment, size: file.plaintextLength, storage: file })
  if (routeId && storage.length) {
    const segments = Array.from({ length: Math.max(...storage.map((file) => file.segment)) + 1 }, (_, index) => index)
    const names = ['qcamera.mp4', 'fcamera.mp4', 'ecamera.mp4', 'dcamera.mp4', 'qlog.zst', 'rlog.zst']
    for (const segment of segments)
      for (const name of names) {
        const path = routeFilePath(routeId, segment, name)
        if (!files.has(path)) files.set(path, { path, name, segment, size: 0, expected: true })
      }
  }
  return [...files.values()].sort((a, b) => a.segment - b.segment || a.name.localeCompare(b.name))
}
export const isLogFile = (file: { name: string }) => /^(qlog|rlog)(\.|$)/.test(file.name)
export const formatBytes = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)
const cameraFileLabels: Record<string, string> = {
  'qcamera.mp4': 'preview.mp4',
  'fcamera.mp4': 'road.mp4',
  'ecamera.mp4': 'wide.mp4',
  'dcamera.mp4': 'cabin.mp4',
}
export const routeFileLabel = (name: string) => cameraFileLabels[name] ?? name
const fileOrder = [...Object.keys(cameraFileLabels), 'qlog.zst', 'rlog.zst']

const available = (file: RouteBrowserFile) => !!file.bundled || !!file.storage?.uploadedAt
export function segmentUploadState(files: RouteBrowserFile[]) {
  if (files.length && files.every(available)) return 'complete'
  const segments = new Set(files.map((file) => file.segment))
  if (segments.size && [...segments].every((segment) => ['qcamera.mp4', 'qlog.zst'].every((name) => files.some((file) => file.segment === segment && file.name === name && available(file))))) return 'preview'
  return 'empty'
}

function UploadRing({ progress }: { progress: number }) {
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100)
  return (
    <svg className="route-upload-ring" viewBox="0 0 20 20" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <circle cx="10" cy="10" r="8" className="route-upload-track" />
      <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${percent} 100`} transform="rotate(-90 10 10)" />
    </svg>
  )
}

function LogPreview({ file, read }: { file: RouteBrowserFile; read: (file: RouteBrowserFile, signal: AbortSignal) => Promise<Uint8Array> }) {
  const [log, setLog] = useState<RouteLog>()
  const [kind, setKind] = useState('')
  const [sample, setSample] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    setLog(undefined)
    setError('')
    void read(file, abort.signal)
      .then((bytes) => parseRouteLog(bytes, abort.signal, false, true, file.name.startsWith('rlog')))
      .then((result) => {
        if (abort.signal.aborted) return
        setLog(result)
        setKind(Object.keys(result.messages ?? result.samples)[0] ?? '')
        setSample(0)
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(error.message)
      })
    return () => abort.abort()
  }, [file, read])
  return (
    <div className="route-log-preview" aria-label="Log file preview">
      {error ? (
        <p role="alert" className="route-error">
          {error}
        </p>
      ) : !log ? (
        <p className="route-notice">Reading log…</p>
      ) : (
        <>
          <div className="route-log-summary">
            <span>
              {Object.values(log.counts)
                .reduce((sum, count) => sum + count, 0)
                .toLocaleString()}{' '}
              messages
            </span>
            <select
              aria-label="Log message type"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value)
                setSample(0)
              }}
            >
              {Object.keys(log.counts)
                .sort()
                .map((type) => (
                  <option key={type} value={type}>
                    {type} ({log.counts[type]})
                  </option>
                ))}
            </select>
          </div>
          {log.truncated ? <p className="route-notice">The log ends mid-message. Showing the complete messages.</p> : null}
          {log.messages?.[kind]?.length ? (
            <label className="route-log-samples">
              Sample {sample + 1} / {log.messages[kind].length} <span>{(log.messages[kind][sample].time - (log.startTime ?? log.messages[kind][0].time)).toFixed(2)}s</span>
              <input type="range" aria-label="Log sample" min={0} max={log.messages[kind].length - 1} value={sample} onChange={(event) => setSample(Number(event.target.value))} />
            </label>
          ) : null}
          <pre>{JSON.stringify(log.messages?.[kind]?.[sample]?.value ?? log.samples[kind] ?? `${log.counts[kind] ?? 0} ${kind} messages`, null, 2)}</pre>
          {log.messages && (log.messages[kind]?.length ?? 0) < (log.counts[kind] ?? 0) ? <p className="route-notice">Preview samples. Download the log for all messages.</p> : null}
        </>
      )}
    </div>
  )
}

type Props = {
  embedded?: boolean
  loading?: boolean
  files: RouteBrowserFile[]
  /** False when the recorded logs say cabin video was off. */
  cabinRecorded?: boolean
  connected: boolean
  uploadBlocked?: string
  busy: string
  uploading: boolean
  read: (file: RouteBrowserFile, signal: AbortSignal) => Promise<Uint8Array>
  onPreview: (file: RouteBrowserFile) => void
  queued?: Set<string>
  uploadProgress?: Record<string, number>
  onUpload: (files: RouteBrowserFile[]) => void
  onDownload: (file: RouteBrowserFile, group?: RouteBrowserFile[]) => void
}
export function RouteFiles({ files: allFiles, cabinRecorded, connected, uploadBlocked, busy, uploading, read, onPreview, onUpload, onDownload, queued = new Set(), uploadProgress = {}, loading = false, embedded = false }: Props) {
  // A route recorded without cabin video has no cabin file to list or request.
  const files = cabinRecorded === false ? allFiles.filter((file) => !(file.expected && file.name === 'dcamera.mp4')) : allFiles
  const [selectedSegment, setSelectedSegment] = useState<number | 'all'>('all')
  const [selectedPath, setSelectedPath] = useState('')
  const segments = [...new Set(files.map((file) => file.segment))]
  const segment = selectedSegment
  const selected = files.find((file) => file.path === selectedPath && file.segment === segment)
  const uploaded = available
  const pending = (file: RouteBrowserFile) => !uploaded(file) && queued.has(file.path)
  const fraction = (group: RouteBrowserFile[]) => group.reduce((sum, file) => sum + (uploaded(file) ? 1 : (uploadProgress[file.path] ?? 0)), 0) / Math.max(1, group.length)
  const shown = files.filter((file) => segment === 'all' || file.segment === segment)
  const groups = [...new Set(shown.map((file) => file.name))]
    .sort((a, b) => (fileOrder.indexOf(a) < 0 ? fileOrder.length : fileOrder.indexOf(a)) - (fileOrder.indexOf(b) < 0 ? fileOrder.length : fileOrder.indexOf(b)) || a.localeCompare(b))
    .map((name) => shown.filter((file) => file.name === name))
  const uploadable = files.filter((file) => !uploaded(file) && !pending(file))
  return (
    <section className={embedded ? 'route-files-content' : 'route-files'} aria-label="Route files" aria-busy={loading}>
      {!embedded ? (
        <div className="route-section-heading">
          <h3>Files</h3>
        </div>
      ) : null}
      {loading && !files.length ? (
        <p className="route-notice" role="status">
          Loading files…
        </p>
      ) : null}
      <div className="route-segments" aria-label="Recording segments">
        {(['all', ...segments] as const).map((value) => {
          const available = files.filter((file) => value === 'all' || file.segment === value)
          return (
            <Button
              key={value}
              aria-label={value === 'all' ? 'All segments' : `Segment ${value}`}
              aria-pressed={segment === value}
              title={`${available.filter(uploaded).length} ${available.some((file) => file.bundled) ? 'available' : 'uploaded'} files`}
              className={`upload-${segmentUploadState(available)}`}
              onClick={() => {
                setSelectedSegment(value)
                setSelectedPath('')
              }}
            >
              {value === 'all' ? 'All' : value}
              {available.some(pending) ? <UploadRing progress={fraction(available)} /> : <span className="route-segment-dot" />}
            </Button>
          )
        })}
      </div>
      <div className="route-segment-files">
        {groups.map((group) => {
          const file = group[0]
          const missing = group.filter((file) => !uploaded(file))
          const waiting = group.some(pending)
          const done = !missing.length
          const key = segment === 'all' ? `all:${file.name}` : file.path
          const name = routeFileLabel(file.name)
          const label = segment === 'all' ? `all segments ${name}` : `segment ${segment} ${name}`
          const firstAvailable = group.find(uploaded)
          const log = isLogFile(file)
          const fileLabel = (
            <>
              {log ? <FileText size={16} /> : <Film size={16} />}
              <span>
                {name}
                <small>
                  {done
                    ? formatBytes(group.reduce((sum, item) => sum + item.size, 0))
                    : waiting
                      ? `${Math.round(Math.max(0, Math.min(1, fraction(group))) * 100)}% uploaded`
                      : segment === 'all'
                        ? `${group.length - missing.length}/${group.length} uploaded`
                        : 'Not uploaded'}
                </small>
              </span>
            </>
          )
          return (
            <div className="route-file-row" key={key}>
              {firstAvailable && !(segment === 'all' && log) ? (
                <Button
                  className="route-file-label"
                  aria-label={`Preview ${label}`}
                  aria-pressed={selectedPath === file.path}
                  onClick={() => {
                    setSelectedPath(selectedPath === file.path ? '' : file.path)
                    if (!log) onPreview(firstAvailable)
                  }}
                >
                  {fileLabel}
                </Button>
              ) : (
                <div className={`route-file-label${firstAvailable ? '' : ' is-missing'}`} title={log && firstAvailable ? 'Select a segment to preview this log' : undefined}>
                  {fileLabel}
                </div>
              )}
              {done ? (
                <>
                  <Check size={14} className="is-uploaded" />
                  <Button aria-label={`Download ${label}`} disabled={!!busy} onClick={() => onDownload(file, segment === 'all' ? group : undefined)}>
                    {busy === key ? <LoaderCircle size={17} className="animate-spin" /> : <Download size={17} />}
                  </Button>
                </>
              ) : (
                <Button
                  aria-label={`Upload ${label}`}
                  title={uploadBlocked || (!connected ? 'Connect the device to request an upload' : 'Request upload')}
                  disabled={!!uploadBlocked || !connected || uploading || missing.every(pending)}
                  onClick={() => onUpload(missing.filter((file) => !pending(file)))}
                >
                  {waiting ? <UploadRing progress={fraction(group)} /> : <Upload size={17} />}
                </Button>
              )}
            </div>
          )
        })}
      </div>
      {!connected && uploadable.length ? <p className="route-notice">Connect the device to request missing files.</p> : null}
      {selected && isLogFile(selected) ? <LogPreview file={selected} read={read} /> : null}
    </section>
  )
}
