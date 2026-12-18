import { AccessDocument, Recording, RecordingFileList, RecordingList, StorageStatus } from '../storage/schema.ts'
import data from './recording.json'

/**
 * The demo drive as storage holds it. `tools/demo-recording/build.ts` in the monorepo made it:
 * openpilot's route summary and storage uploader stored the drive on a local storage server,
 * and this file keeps the server's answers. The stored objects are in `public/demo/`.
 */
export const demoRecording = {
  owner: data.owner,
  routeId: data.route,
  list: RecordingList.parse(data.answers.recordings),
  recording: Recording.parse(data.answers.recording),
  files: RecordingFileList.parse(data.answers.files).files,
  status: StorageStatus.parse(data.answers.storage),
  access: AccessDocument.parse(data.answers.access),
}

/** One drive lasts this long. The device repeats it. */
export const DEMO_DRIVE_SECONDS = 60

type Fix = [time: number, latitude: number, longitude: number, speed: number, bearingDeg: number, horizontalAccuracy: number]
const track = data.gps as Fix[]

/** The recorded GPS fix at drive time `time` (seconds), interpolated between fixes. */
export function demoPosition(time: number) {
  const t = Math.min(Math.max(0, time % DEMO_DRIVE_SECONDS), track.at(-1)![0])
  let index = 1
  while (index < track.length - 1 && track[index][0] < t) index++
  const [a, b] = [track[index - 1], track[index]]
  const fraction = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0
  const mix = (column: 1 | 2 | 3 | 5) => a[column] + (b[column] - a[column]) * fraction
  return { latitude: mix(1), longitude: mix(2), speed: mix(3), bearingDeg: fraction < 0.5 ? a[4] : b[4], horizontalAccuracy: mix(5) }
}

/** The web path of a stored recording file, for example `0/rlog.zst`. */
export const demoFileUrl = (file: string) => `/demo/recordings/${demoRecording.routeId}/files/${file}`
