// Capture Android Auto screens on Google's Desktop Head Unit (DHU), through a USB phone with Android Auto, with simulated car data.
// Usage: bun scripts/capture-android-auto.ts
//
// Needs, once per session (only with the phone owner's consent):
// - The debug and test APKs: `bun run build --mode native && bun run android:sync && cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest`.
//   Debug and test-signed builds share the debug key, so the install keeps the app's pairings.
// - Android Auto developer mode on the phone with "Start head unit server" running. Turn it off again afterwards.
// - The DHU in $DHU_DIR (default ~/android-sdk-extra/extras/google/auto), its libc++ in $DHU_LIBS, and xvfb-run.
//
// CarUiPreviewTest freezes the car view model with simulated data and never sends device commands. Do not tap the personality
// button here: it writes the real device. Search results come from the phone's selected device. The camera views show the app's
// demo drive (the app's demo recording, opened as the demo device does, with the lane overlay), not a device stream.
// Writes WebP images to site/public/app-screenshots/android-auto-*.webp and the page site/src/docs/app/android-auto.mdx.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDemoDisplay } from '../src/demo/display.ts'
import { demoPublicFiles } from '../src/demo/public-files.ts'
import { LogReader } from '../src/log-reader/index.ts'
import { inspectRouteLog, routeLogFrame } from '../src/route-log.ts'

const app = resolve(import.meta.dir, '..')
const outDir = resolve(process.env.SCREENSHOT_OUT_DIR || resolve(app, '../site/public/app-screenshots'))
const docPath = resolve(process.env.ANDROID_AUTO_DOC || resolve(app, '../site/src/docs/app/android-auto.mdx'))
const dhuDir = process.env.DHU_DIR || join(homedir(), 'android-sdk-extra/extras/google/auto')
const dhuLibs = process.env.DHU_LIBS || join(homedir(), 'android-sdk-extra/dhu-libs/root/usr/lib/x86_64-linux-gnu')
const apk = (path: string) => resolve(app, 'android/app/build/outputs/apk', path)
/** Demo video time for the camera views: engaged at about 40 km/h, with a calibrated model. */
const DEMO_TIME = 20

// 720p DHU, full-screen layout: the left button column (search, personality, camera) and the keyboard's letter keys.
// In camera mode, Road, Wide, and Cabin take the place of + and - at the bottom of the column.
const TAP = { search: [130, 60], camera: [130, 228], back: [122, 64], road: [130, 492], wide: [130, 576], cabin: [130, 660] }
const KEYS: Record<string, [number, number]> = { t: [605, 507], a: [359, 562], r: [535, 507], u: [745, 507] }

const SHOTS: { id: string; description: string }[] = [
  { id: 'home', description: 'Parked, no route: the device position on the map, with search, driving personality, and the camera button in the left column.' },
  { id: 'preview', description: 'A route preview while parked: the whole route and the trip estimate.' },
  { id: 'guidance', description: 'Guidance: the turn card with the next turn, the trip card, speed with the road speed limit, driver monitoring, and the green engaged border.' },
  { id: 'warning', description: 'A driving warning: host alert and orange border.' },
  { id: 'error', description: 'A critical alert: host alert and red border.' },
  { id: 'search', description: 'Search: Android Auto keyboard.' },
  { id: 'search-results', description: 'Search results from the device.' },
  { id: 'camera-road', description: 'Camera, Road: live video with lane lines, road edges, and path; Road, Wide, and Cabin buttons in place of zoom.' },
  { id: 'camera-wide', description: 'Camera, Wide: the fisheye camera with the same overlay.' },
  { id: 'camera-cabin', description: 'Camera, Cabin: the driver camera, without overlay.' },
]

const run = (command: string, args: string[]) => {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
const adb = (...args: string[]) => run('adb', args)
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const servers = adb('shell', 'cat /proc/net/tcp /proc/net/tcp6')
if (!servers.split('\n').some((line) => line.includes(':149D') && line.trim().split(/\s+/)[3] === '0A'))
  throw new Error('Android Auto head unit server is not running: Android Auto settings > menu > Start head unit server (developer mode).')
for (const file of ['debug/app-arm64-v8a-debug.apk', 'androidTest/debug/app-debug-androidTest.apk'])
  if (!existsSync(apk(file))) throw new Error(`Missing ${apk(file)}. Build the debug and test APKs first.`)

const work = mkdtempSync(join(tmpdir(), 'asius-android-auto-'))
adb('install', '-r', '-d', apk('debug/app-arm64-v8a-debug.apk'))
adb('install', '-r', apk('androidTest/debug/app-debug-androidTest.apk'))
// The demo drive's frames and its inCarState at one moment, as the app's demo stream sends them.
const demoLog = await inspectRouteLog(LogReader(new Blob([await demoPublicFiles.bytes('0/rlog.zst')]).stream()))
for (const [name, video, logCamera] of [['road', 'fcamera.mp4', 'road'], ['wide', 'ecamera.mp4', 'wideRoad'], ['driver', 'dcamera.mp4', 'driver']] as const) {
  const clear = join(work, video)
  writeFileSync(clear, new Uint8Array(await (await demoPublicFiles.video(`0/${video}`)).arrayBuffer()))
  run('ffmpeg', ['-v', 'error', '-y', '-ss', String(DEMO_TIME), '-i', clear, '-frames:v', '1', join(work, `demo-${name}.png`)])
  if (logCamera !== 'driver') {
    const display = await createDemoDisplay(1, routeLogFrame(demoLog, logCamera, DEMO_TIME), logCamera)
    writeFileSync(join(work, `demo-state-${name}.json`), JSON.stringify(display.state))
  }
}
const files = '/sdcard/Android/data/ai.asius.app/files'
for (const name of ['demo-road.png', 'demo-wide.png', 'demo-driver.png', 'demo-state-road.json', 'demo-state-wide.json']) adb('push', join(work, name), `${files}/${name}`)
const fixture = spawn('adb', ['shell', 'am', 'instrument', '-w', '-e', 'carPreview', 'true', '-e', 'class', 'ai.asius.app.car.CarUiPreviewTest#previewCarScreens', 'ai.asius.app.test/androidx.test.runner.AndroidJUnitRunner'], { stdio: 'ignore' })
await sleep(5000)
adb('forward', 'tcp:5277', 'tcp:5277')
const dhu = spawn('xvfb-run', ['-a', '-s', '-screen 0 1920x1080x24', './desktop-head-unit', '--adb', '-c', join(dhuDir, 'config/default_720p.ini')], {
  cwd: dhuDir,
  env: { ...process.env, LD_LIBRARY_PATH: `${dhuLibs}:.`, SDL_RENDER_DRIVER: 'software', SDL_AUDIODRIVER: 'dummy' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let log = ''
const collect = (chunk: Buffer) => {
  log += chunk
}
dhu.stdout.on('data', collect)
dhu.stderr.on('data', collect)
const send = (command: string) => dhu.stdin.write(`${command}\n`)
const scene = (name: string) => adb('shell', 'am', 'broadcast', '-a', 'ai.asius.app.test.CAR_SCENE', '-p', 'ai.asius.app', '--es', 'scene', name)
const shot = async (id: string) => {
  send(`screenshot ${join(work, `${id}.png`)}`)
  await sleep(1500)
}

try {
  for (let wait = 0; !log.includes('connected') && wait < 30; wait++) await sleep(1000)
  if (!log.includes('connected')) throw new Error(`The DHU did not connect:\n${log.slice(-2000)}`)
  // Android Auto opens the last navigation app; the map style and tiles need a moment.
  await sleep(14000)
  scene('home'); await sleep(4000); await shot('home')
  scene('preview'); await sleep(4000); await shot('preview')
  // The first guidance raises a turn notification; wait until it hides.
  scene('guidance'); await sleep(10000); await shot('guidance')
  scene('warning'); await sleep(4000); await shot('warning')
  scene('error'); await sleep(4000); await shot('error')
  // Back to plain guidance, so search and the camera views show the green engaged border.
  scene('guidance'); await sleep(4000)
  send(`tap ${TAP.search.join(' ')}`); await sleep(4000); await shot('search')
  for (const key of 'tartu') { send(`tap ${KEYS[key]!.join(' ')}`); await sleep(500) }
  await sleep(5000); await shot('search-results')
  send(`tap ${TAP.back.join(' ')}`); await sleep(3000)
  send(`tap ${TAP.camera.join(' ')}`); await sleep(5000); await shot('camera-road')
  send(`tap ${TAP.wide.join(' ')}`); await sleep(3000); await shot('camera-wide')
  send(`tap ${TAP.cabin.join(' ')}`); await sleep(3000); await shot('camera-cabin')
  send(`tap ${TAP.road.join(' ')}`); await sleep(1000)
  send(`tap ${TAP.camera.join(' ')}`); await sleep(3000)
} finally {
  try { scene('stop') } catch {}
  send('quit'); await sleep(2000)
  dhu.kill(); fixture.kill()
  try { adb('forward', '--remove', 'tcp:5277') } catch {}
  for (const name of ['demo-road.png', 'demo-wide.png', 'demo-driver.png', 'demo-state-road.json', 'demo-state-wide.json']) {
    try { adb('shell', 'rm', '-f', `${files}/${name}`) } catch {}
  }
}

const shots = SHOTS
for (const { id } of shots) {
  const source = join(work, `${id}.png`)
  if (!existsSync(source)) throw new Error(`Missing screenshot ${id}`)
  run('ffmpeg', ['-v', 'error', '-y', '-i', source, '-c:v', 'libwebp', '-quality', '88', join(outDir, `android-auto-${id}.webp`)])
}

const page = [
  '---',
  'title: Android Auto',
  'description: The Asius app on Android Auto: navigation, driving display, driving personality, live camera with the lane overlay, and search.',
  '---',
  '',
  "Captured on Google's Desktop Head Unit through a phone, with simulated car data. The camera views show the app's demo drive.",
  '',
  ...shots.flatMap(({ id, description }) => [`![${description}](/app-screenshots/android-auto-${id}.webp)`, '']),
].join('\n')
writeFileSync(docPath, page)
console.log(`Wrote ${shots.length} Android Auto screenshots to ${outDir} and ${docPath}. PNGs: ${work}`)
