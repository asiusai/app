// Capture real iOS app screenshots from a USB-connected iPhone for docs and marketing.
// Usage:
//   bun run screenshots:ios                       # capture all iOS screens -> site/public/app-screenshots/ios-*.webp
//   bun run screenshots:ios --shots home-map,home-camera,settings
//   bun run screenshots:ios --single home-map     # grab current iPhone screen via DVT (no WDA needed)
//   bun run screenshots:ios --out /tmp/ios --format both --width 0
//   bun run screenshots:ios --doc ../site/src/docs/app/ios.mdx
//
// Requirements:
// - USB-connected iPhone with `ai.asius.app` installed and paired to a device (default bench: 192.168.42.2).
// - For full automated capture: WebDriverAgent (`ai.asius.wda.xctrunner`) signed & installed on the iPhone.
//   If WDA is not already listening on $WDA_URL (default http://127.0.0.1:8100), this script starts
//   pymobiledevice3 tunneld, usbmux forward 8100, and xcuitest automatically (pass --no-autostart to skip).
//   If iOS prompts "Enter iPhone Passcode for XCTest (Enable UI Automation)", enter the passcode on the phone.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ASIUS_BUNDLE_ID = 'ai.asius.app'
const WDA_BUNDLE_ID = 'ai.asius.wda.xctrunner'
const DEFAULT_WDA_URL = 'http://127.0.0.1:8100'
const DEFAULT_DRAGON_HOST = '192.168.42.2'
const DRAGON_SSH_KEY = process.env.DRAGON_SSH_KEY || join(homedir(), '.ssh/asius_operator_ed25519')
const DRAGON_CLI = '/data/openpilot/openpilot/system/fake/cli.py'
const UVX_BIN = existsSync(join(homedir(), '.local/bin/uvx')) ? join(homedir(), '.local/bin/uvx') : 'uvx'

interface ShotMeta {
  id: string
  section: string
  description: string
}

const SHOTS: ShotMeta[] = [
  { id: 'home-map', section: 'Driving & navigation', description: 'Main iOS driving screen with live map, speed, driver monitoring, search, and personality selector.' },
  { id: 'home-camera', section: 'Driving & navigation', description: 'Live WebRTC H.264 road camera stream on iOS with lane lines and path overlay.' },
  { id: 'home-camera-wide', section: 'Driving & navigation', description: 'Live wide-angle camera view on iOS with driving path overlay.' },
  { id: 'home-camera-driver', section: 'Driving & navigation', description: 'Live cabin driver-monitoring camera view on iOS.' },
  { id: 'home-warning', section: 'Driving & navigation', description: 'Driving warning banner and orange alert border on iOS.' },
  { id: 'home-critical', section: 'Driving & navigation', description: 'Critical takeover alert banner and red border on iOS.' },
  { id: 'navigation-search', section: 'Driving & navigation', description: 'Destination search and recent shortcuts on iOS.' },
  { id: 'navigation-route', section: 'Driving & navigation', description: 'Active route summary with ETA, distance, and clickable map route alternatives on iOS.' },
  { id: 'drives', section: 'Drives & recordings', description: 'Recorded drives list with distance, duration, map preview, and filter on iOS.' },
  { id: 'drive-playback', section: 'Drives & recordings', description: 'Recorded drive playback with path overlay and telemetry tabs on iOS.' },
  { id: 'settings', section: 'Settings & tools', description: 'Settings menu on iOS for Controls, Network, Access, Software, App settings, and Developer tools.' },
  { id: 'controls', section: 'Settings & tools', description: 'Driving personality, device name, openpilot toggles, calibration, and power actions on iOS.' },
  { id: 'network', section: 'Settings & tools', description: 'Connected Wi-Fi status and nearby networks on iOS.' },
  { id: 'software', section: 'Settings & tools', description: 'Installed openpilot branch, VamOS version, and software updates on iOS.' },
  { id: 'app-settings', section: 'Settings & tools', description: 'Theme, units, app public key, and server settings on iOS.' },
  { id: 'developer', section: 'Settings & tools', description: 'Device public key, GitHub SSH keys, and developer toggles on iOS.' },
  { id: 'parameters', section: 'Settings & tools', description: 'Searchable live openpilot parameter editor on iOS.' },
  { id: 'terminal', section: 'Settings & tools', description: 'In-app device terminal shell on iOS.' },
  { id: 'cabana', section: 'Settings & tools', description: 'Live CAN bus signal viewer and DBC decoder on iOS.' },
  { id: 'access', section: 'Access', description: 'Authorized apps, permission controls, and Share access entry on iOS.' },
  { id: 'share-access', section: 'Access', description: 'Unified Share access flow with QR scanner and pairing-link paste on iOS.' },
]

interface CliOptions {
  outDir: string
  prefix: string
  width: number
  format: 'webp' | 'png' | 'both'
  wdaUrl: string
  dragonHost: string | null
  autoStart: boolean
  shots: Set<string> | null
  single: string | null
  docPath: string | null
}

function parseArgs(argv: string[]): CliOptions {
  const appDir = resolve(import.meta.dir, '..')
  const opts: CliOptions = {
    outDir: resolve(process.env.SCREENSHOT_OUT_DIR || resolve(appDir, '../site/public/app-screenshots')),
    prefix: process.env.IOS_SCREENSHOT_PREFIX ?? 'ios-',
    width: Number(process.env.IOS_SCREENSHOT_WIDTH ?? 780),
    format: 'webp',
    wdaUrl: process.env.WDA_URL || DEFAULT_WDA_URL,
    dragonHost: process.env.DRAGON_HOST || DEFAULT_DRAGON_HOST,
    autoStart: true,
    shots: null,
    single: null,
    docPath: process.env.IOS_SCREENSHOT_DOC ? resolve(process.env.IOS_SCREENSHOT_DOC) : null,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      console.log(`Usage: bun scripts/capture-ios.ts [options]

Options:
  --out <dir>          Output directory (default: site/public/app-screenshots)
  --prefix <str>       Filename prefix (default: "ios-", pass "" for none)
  --width <px>         Target width in pixels; 0 keeps native Retina size (default: 780)
  --format <fmt>       webp | png | both (default: webp)
  --shots <a,b,c>      Comma-separated shot IDs to capture
  --single <id>        Capture the current iPhone screen once via DVT (no WDA needed)
  --dragon <host>      Fake-mode Dragon SSH host for driving/alert scenes (default: ${DEFAULT_DRAGON_HOST})
  --no-dragon          Skip fake car controls; capture current live device state as-is
  --wda <url>          WebDriverAgent URL (default: ${DEFAULT_WDA_URL})
  --no-autostart       Require WDA to already be running; do not start tunneld/xcuitest
  --doc <path>         Write a Markdown gallery page referencing the captured screenshots

Shot IDs:
  ${SHOTS.map((s) => s.id).join(', ')}`)
      process.exit(0)
    }
    if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(argv[++i]!)
    else if (arg === '--prefix' && argv[i + 1] !== undefined) opts.prefix = argv[++i]!
    else if (arg === '--width' && argv[i + 1]) opts.width = Number(argv[++i]!)
    else if (arg === '--format' && argv[i + 1]) {
      const f = argv[++i]!
      if (f !== 'webp' && f !== 'png' && f !== 'both') throw new Error(`Invalid --format: ${f}`)
      opts.format = f
    } else if (arg === '--shots' && argv[i + 1]) {
      opts.shots = new Set(argv[++i]!.split(',').map((s) => s.trim()).filter(Boolean))
    } else if (arg === '--single' && argv[i + 1]) opts.single = argv[++i]!
    else if (arg === '--dragon' && argv[i + 1]) opts.dragonHost = argv[++i]!
    else if (arg === '--no-dragon') opts.dragonHost = null
    else if (arg === '--wda' && argv[i + 1]) opts.wdaUrl = argv[++i]!.replace(/\/$/, '')
    else if (arg === '--no-autostart') opts.autoStart = false
    else if (arg === '--doc' && argv[i + 1]) opts.docPath = resolve(argv[++i]!)
    else throw new Error(`Unknown option: ${arg}`)
  }
  return opts
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

function encodeImage(pngBuf: Buffer, outBase: string, width: number, format: 'webp' | 'png' | 'both'): string[] {
  const vf = width > 0 ? ['-vf', `scale=${width}:-2:flags=lanczos`] : []
  const written: string[] = []
  if (format === 'webp' || format === 'both') {
    const dest = `${outBase}.webp`
    const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-vcodec', 'png', '-i', 'pipe:0', ...vf, '-c:v', 'libwebp', '-quality', '88', '-compression_level', '5', dest], {
      input: pngBuf,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (res.status !== 0) throw new Error(`ffmpeg webp failed for ${dest}: ${res.stderr.toString()}`)
    written.push(dest)
  }
  if (format === 'png' || format === 'both') {
    const dest = `${outBase}.png`
    if (width > 0) {
      const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-vcodec', 'png', '-i', 'pipe:0', ...vf, dest], {
        input: pngBuf,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      if (res.status !== 0) throw new Error(`ffmpeg png failed for ${dest}: ${res.stderr.toString()}`)
    } else {
      writeFileSync(dest, pngBuf)
    }
    written.push(dest)
  }
  return written
}

// ---------------------------------------------------------------------------
// Optional fake-mode Dragon SSH control (only used when --dragon is reachable)
// ---------------------------------------------------------------------------
function sshArgs(host: string): string[] {
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'StrictHostKeyChecking=accept-new']
  if (existsSync(DRAGON_SSH_KEY)) args.unshift('-i', DRAGON_SSH_KEY)
  args.push(`vamos@${host}`)
  return args
}

function dragonReachable(host: string): boolean {
  const res = spawnSync('ssh', [...sshArgs(host), `test -f ${DRAGON_CLI}`], { stdio: 'ignore' })
  return res.status === 0
}

function dragonCtl(host: string, args: string[]): void {
  const quoted = args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')
  const cmd = `sudo -u stack env PYTHONPATH=/data/openpilot /usr/local/venv/bin/python ${DRAGON_CLI} ${quoted}`
  const res = spawnSync('ssh', [...sshArgs(host), cmd], { encoding: 'utf8' })
  if (res.status !== 0) {
    console.warn(`  [warn] dragon ctl ${args.join(' ')} failed: ${(res.stderr || res.stdout).trim()}`)
  }
}

// ---------------------------------------------------------------------------
// WDA + pymobiledevice3 helpers
// ---------------------------------------------------------------------------
async function wdaFetch<T = unknown>(baseUrl: string, path: string, method = 'GET', body?: unknown, timeoutMs = 20_000): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  let data: T
  try {
    data = JSON.parse(text) as T
  } catch {
    throw new Error(`WDA ${method} ${path} returned non-JSON (${res.status}): ${text.slice(0, 180)}`)
  }
  return { status: res.status, data }
}

async function isWdaReady(wdaUrl: string): Promise<boolean> {
  try {
    const { status, data } = await wdaFetch<{ value?: { ready?: boolean } }>(wdaUrl, '/status', 'GET', undefined, 2500)
    return status === 200 && Boolean(data.value?.ready)
  } catch {
    return false
  }
}

async function isTunneldUp(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:49151/', { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function ensureTunneld(spawned: ChildProcess[]): Promise<void> {
  if (await isTunneldUp()) return
  const sudoCheck = spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore' })
  if (sudoCheck.status !== 0) {
    throw new Error('pymobiledevice3 remote tunneld is not running and passwordless sudo is unavailable. Start it in another terminal:\n  sudo uvx --from pymobiledevice3 pymobiledevice3 remote tunneld')
  }
  console.log('Starting pymobiledevice3 remote tunneld...')
  const proc = spawn('sudo', [UVX_BIN, '--from', 'pymobiledevice3', 'pymobiledevice3', 'remote', 'tunneld'], { stdio: 'ignore' })
  spawned.push(proc)
  for (let i = 0; i < 20; i++) {
    await sleep(500)
    if (await isTunneldUp()) return
  }
  throw new Error('Timed out waiting for pymobiledevice3 remote tunneld on 127.0.0.1:49151.')
}

async function ensureWda(wdaUrl: string, autoStart: boolean, spawned: ChildProcess[]): Promise<void> {
  if (await isWdaReady(wdaUrl)) return
  if (!autoStart) throw new Error(`WebDriverAgent is not reachable at ${wdaUrl}. Start tunneld, usbmux forward 8100, and xcuitest ${WDA_BUNDLE_ID}.`)

  await ensureTunneld(spawned)
  console.log('Forwarding USB port 8100 and starting WebDriverAgent on iPhone...')
  const fwd = spawn(UVX_BIN, ['--from', 'pymobiledevice3', 'pymobiledevice3', 'usbmux', 'forward', '8100', '8100'], { stdio: 'ignore' })
  spawned.push(fwd)
  await sleep(1000)

  const xc = spawn(UVX_BIN, ['--from', 'pymobiledevice3', 'pymobiledevice3', 'developer', 'dvt', 'xcuitest', WDA_BUNDLE_ID, '--tunnel', ''], { stdio: 'ignore' })
  spawned.push(xc)

  let warned = false
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    if (await isWdaReady(wdaUrl)) return
    if (i === 10 && !warned) {
      warned = true
      console.log('Waiting for WDA... If the iPhone prompts "Enter iPhone Passcode for XCTest (Enable UI Automation)", enter the passcode now.')
    }
  }
  throw new Error(`Timed out waiting for WebDriverAgent at ${wdaUrl}. Make sure the iPhone is unlocked and UI Automation is enabled.`)
}

class WdaClient {
  readonly baseUrl: string
  readonly sessionId: string
  readonly width: number
  readonly height: number

  private constructor(baseUrl: string, sessionId: string, width: number, height: number) {
    this.baseUrl = baseUrl
    this.sessionId = sessionId
    this.width = width
    this.height = height
  }

  static async connect(baseUrl: string): Promise<WdaClient> {
    const created = await wdaFetch<{ sessionId?: string; value?: { sessionId?: string } }>(baseUrl, '/session', 'POST', {
      capabilities: { alwaysMatch: { bundleId: ASIUS_BUNDLE_ID, waitForQuiescence: false } },
    })
    const sessionId = created.data.sessionId || created.data.value?.sessionId
    if (!sessionId) throw new Error('Failed to start WDA session for ai.asius.app.')
    await wdaFetch(baseUrl, `/session/${sessionId}/appium/settings`, 'POST', {
      settings: { waitForIdleTimeout: 0, animationCoolOffTimeout: 0, snapshotMaxDepth: 25, shouldUseCompactResponses: true },
    }).catch(() => {})
    const screen = await wdaFetch<{ value?: { screenSize?: { width?: number; height?: number } } }>(baseUrl, '/wda/screen')
    const width = Math.round(screen.data.value?.screenSize?.width || 375)
    const height = Math.round(screen.data.value?.screenSize?.height || 812)
    return new WdaClient(baseUrl, sessionId, width, height)
  }

  async activateApp(): Promise<void> {
    await wdaFetch(this.baseUrl, `/session/${this.sessionId}/wda/apps/activate`, 'POST', { bundleId: ASIUS_BUNDLE_ID })
  }

  async screenshotPng(): Promise<Buffer> {
    const { data } = await wdaFetch<{ value?: string }>(this.baseUrl, '/screenshot')
    if (!data.value) throw new Error('WDA /screenshot returned empty data')
    return Buffer.from(data.value, 'base64')
  }

  async tapPoint(x: number, y: number): Promise<void> {
    await wdaFetch(this.baseUrl, `/session/${this.sessionId}/actions`, 'POST', {
      actions: [
        {
          type: 'pointer',
          id: 'finger1',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 50 },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
    await sleep(450)
  }

  async tapNorm(nx: number, ny: number): Promise<void> {
    await this.tapPoint((nx / 1000) * this.width, (ny / 1000) * this.height)
  }

  async swipeNorm(x1: number, y1: number, x2: number, y2: number, durationMs = 320): Promise<void> {
    await wdaFetch(this.baseUrl, `/session/${this.sessionId}/actions`, 'POST', {
      actions: [
        {
          type: 'pointer',
          id: 'finger1',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round((x1 / 1000) * this.width), y: Math.round((y1 / 1000) * this.height) },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', duration: durationMs, x: Math.round((x2 / 1000) * this.width), y: Math.round((y2 / 1000) * this.height) },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
    await sleep(450)
  }

  async type(text: string): Promise<void> {
    await wdaFetch(this.baseUrl, `/session/${this.sessionId}/wda/keys`, 'POST', { value: [...text] })
    await sleep(400)
  }

  async findElements(predicate: string): Promise<string[]> {
    const { status, data } = await wdaFetch<{ value?: Array<{ ELEMENT?: string; 'element-6066-11e4-a52e-4f735466cecf'?: string }> }>(
      this.baseUrl,
      `/session/${this.sessionId}/elements`,
      'POST',
      { using: 'predicate string', value: predicate },
    )
    if (status !== 200 || !Array.isArray(data.value)) return []
    return data.value.map((el) => el['element-6066-11e4-a52e-4f735466cecf'] || el.ELEMENT || '').filter(Boolean)
  }

  async elementRect(id: string): Promise<{ x: number; y: number; width: number; height: number } | null> {
    const { status, data } = await wdaFetch<{ value?: { x: number; y: number; width: number; height: number } }>(this.baseUrl, `/session/${this.sessionId}/element/${id}/rect`)
    if (status !== 200 || !data.value) return null
    return data.value
  }

  /** Find a visible element by exact label/name (or substring) and tap its center; scrolls if needed. */
  async tapLabel(
    label: string,
    { contains = false, maxScrolls = 3, scrollFromY = 740, fallbackNorm }: { contains?: boolean; maxScrolls?: number; scrollFromY?: number; fallbackNorm?: [number, number] } = {},
  ): Promise<boolean> {
    const escaped = label.replace(/"/g, '\\"')
    const op = contains ? 'CONTAINS[c]' : '=='
    const predicate = `label ${op} "${escaped}" OR name ${op} "${escaped}"`

    for (let attempt = 0; attempt <= maxScrolls; attempt++) {
      const ids = await this.findElements(predicate)
      for (const id of ids) {
        const rect = await this.elementRect(id)
        if (!rect || rect.width <= 0 || rect.height <= 0) continue
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2
        if (cy >= 55 && cy <= this.height - 20) {
          await this.tapPoint(cx, cy)
          return true
        }
      }
      if (attempt < maxScrolls) {
        await this.swipeNorm(500, scrollFromY, 500, 320, 320)
      }
    }

    if (fallbackNorm) {
      await this.tapNorm(fallbackNorm[0], fallbackNorm[1])
      return true
    }
    return false
  }

  async hasLabel(label: string, contains = true): Promise<boolean> {
    const escaped = label.replace(/"/g, '\\"')
    const op = contains ? 'CONTAINS[c]' : '=='
    const ids = await this.findElements(`label ${op} "${escaped}" OR name ${op} "${escaped}"`)
    return ids.length > 0
  }

  async selectCamera(target: 'Road' | 'Wide' | 'Driver'): Promise<void> {
    for (let i = 0; i < 4; i++) {
      if (await this.hasLabel(`Camera: ${target}`)) return
      const tapped = await this.tapLabel('Show the next camera', { contains: true, maxScrolls: 0, fallbackNorm: [90, 440] })
      if (!tapped) return
      await sleep(900)
    }
  }

  async goBack(): Promise<void> {
    const tapped = await this.tapLabel('Back', { contains: true, maxScrolls: 0 })
    if (!tapped) await this.swipeNorm(18, 500, 340, 500, 220)
    await sleep(450)
  }

  /** Clear any open route/search and return to Home scrolled to top. */
  async returnHome(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      if (await this.hasLabel('Close search')) {
        await this.tapLabel('Close search', { maxScrolls: 0 })
        await sleep(400)
      }
      if (await this.hasLabel('End route')) {
        await this.tapLabel('End route', { maxScrolls: 0 })
        await sleep(700)
      }
      if ((await this.hasLabel('Where to?')) || (await this.hasLabel('Map', false))) {
        // Tap Map to ensure scroll-to-top on Home.
        await this.tapLabel('Map', { maxScrolls: 0 })
        await sleep(400)
        return
      }
      await this.goBack()
    }
  }

  /** Scroll the Home bottom sheet up so Drives / Settings / Share are visible. */
  async revealHomeSheet(): Promise<void> {
    if (await this.hasLabel('Settings', false)) {
      const ids = await this.findElements('label == "Settings" OR name == "Settings"')
      for (const id of ids) {
        const rect = await this.elementRect(id)
        if (rect && rect.y + rect.height / 2 < this.height - 25) return
      }
    }
    await this.swipeNorm(500, 895, 500, 360, 320)
    await sleep(400)
  }
}

async function captureSingleViaDvt(opts: CliOptions, spawned: ChildProcess[]): Promise<void> {
  await ensureTunneld(spawned)
  mkdirSync(opts.outDir, { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'asius-ios-shot-'))
  try {
    const rawPng = join(work, 'screen.png')
    const res = spawnSync(UVX_BIN, ['--from', 'pymobiledevice3', 'pymobiledevice3', 'developer', 'dvt', 'screenshot', '--tunnel', '', rawPng], { encoding: 'utf8' })
    if (res.status !== 0) throw new Error(`dvt screenshot failed: ${res.stderr || res.stdout}`)
    const outBase = join(opts.outDir, `${opts.prefix}${opts.single}`)
    const files = encodeImage(readFileSync(rawPng), outBase, opts.width, opts.format)
    console.log(`Captured ${files.join(', ')}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const spawned: ChildProcess[] = []

  const cleanup = () => {
    for (const proc of spawned) {
      try {
        proc.kill('SIGTERM')
      } catch {}
    }
  }
  process.on('SIGINT', () => {
    cleanup()
    process.exit(130)
  })

  try {
    if (opts.single) {
      await captureSingleViaDvt(opts, spawned)
      return
    }

    mkdirSync(opts.outDir, { recursive: true })
    await ensureWda(opts.wdaUrl, opts.autoStart, spawned)
    const wda = await WdaClient.connect(opts.wdaUrl)
    await wda.activateApp()
    await sleep(1500)

    const useDragon = Boolean(opts.dragonHost && dragonReachable(opts.dragonHost))
    if (opts.dragonHost && !useDragon) {
      console.log(`Dragon ${opts.dragonHost} not reachable in fake mode; capturing live state without car controls.`)
    } else if (useDragon) {
      console.log(`Using fake-mode Dragon at ${opts.dragonHost} for driving and alert scenes.`)
    }

    const want = (id: string) => !opts.shots || opts.shots.has(id)
    const captured: ShotMeta[] = []
    const shotById = new Map(SHOTS.map((s) => [s.id, s]))

    const save = async (id: string, settleMs = 700) => {
      if (!want(id)) return
      await sleep(settleMs)
      const png = await wda.screenshotPng()
      const outBase = join(opts.outDir, `${opts.prefix}${id}`)
      const files = encodeImage(png, outBase, opts.width, opts.format)
      const meta = shotById.get(id)
      if (meta) captured.push(meta)
      console.log(`captured ${files.map((f) => f.split('/').pop()).join(', ')}`)
    }

    try {
      await wda.returnHome()

      // --- 1. Driving & navigation ---
      const needsDriving = ['home-map', 'home-camera', 'home-camera-wide', 'home-camera-driver', 'home-warning', 'home-critical'].some(want)
      if (needsDriving && useDragon && opts.dragonHost) {
        dragonCtl(opts.dragonHost, ['ignition', 'on'])
        dragonCtl(opts.dragonHost, ['gear', 'drive'])
        dragonCtl(opts.dragonHost, ['speed', '55'])
        dragonCtl(opts.dragonHost, ['engage'])
        await sleep(2200)
      }

      if (want('home-map')) {
        await wda.tapLabel('Map', { maxScrolls: 0, fallbackNorm: [795, 100] })
        await save('home-map', 1200)
      }

      if (['home-camera', 'home-camera-wide', 'home-camera-driver', 'home-warning', 'home-critical'].some(want)) {
        await wda.tapLabel('Camera', { maxScrolls: 0, fallbackNorm: [909, 100] })
        await sleep(2200)

        if (want('home-camera') || want('home-warning') || want('home-critical')) {
          await wda.selectCamera('Road')
          await save('home-camera', 1200)
        }
        if (want('home-camera-wide')) {
          await wda.selectCamera('Wide')
          await save('home-camera-wide', 1400)
        }
        if (want('home-camera-driver')) {
          await wda.selectCamera('Driver')
          await save('home-camera-driver', 1400)
        }

        if ((want('home-warning') || want('home-critical')) && useDragon && opts.dragonHost) {
          await wda.selectCamera('Road')
          await sleep(1000)
          if (want('home-warning')) {
            dragonCtl(opts.dragonHost, ['alert', 'Steer Unavailable', 'Check torque sensor', '--status', 'userPrompt', '--size', 'mid', '--sound', 'prompt'])
            await save('home-warning', 1200)
          }
          if (want('home-critical')) {
            dragonCtl(opts.dragonHost, ['alert', 'Take control immediately', 'System unavailable', '--status', 'critical', '--size', 'full', '--sound', 'warningImmediateSystem'])
            await save('home-critical', 1200)
          }
          dragonCtl(opts.dragonHost, ['alert', 'clear'])
        }
      }

      // Reset to parked before navigation, drives, and settings (keeps busy-locked pages open).
      if (useDragon && opts.dragonHost) {
        dragonCtl(opts.dragonHost, ['reset'])
        await sleep(1200)
      }

      if (want('navigation-search') || want('navigation-route')) {
        await wda.tapLabel('Map', { maxScrolls: 0, fallbackNorm: [795, 100] })
        await sleep(600)
        await wda.tapLabel('Where to?', { contains: true, maxScrolls: 0, fallbackNorm: [250, 792] })
        await sleep(800)
        await save('navigation-search', 500)
        if (want('navigation-route')) {
          await wda.type('Tartu')
          await sleep(1500)
          await wda.tapLabel('Tartu', { contains: true, maxScrolls: 0, fallbackNorm: [300, 310] })
          await save('navigation-route', 2000)
          await wda.tapLabel('End route', { maxScrolls: 0 })
          await sleep(600)
        } else {
          await wda.tapLabel('Close search', { maxScrolls: 0 })
          await sleep(400)
        }
      }

      // --- 2. Drives & recordings ---
      if (want('drives') || want('drive-playback')) {
        await wda.returnHome()
        await wda.revealHomeSheet()
        await wda.tapLabel('Drives', { maxScrolls: 1, scrollFromY: 880 })
        // Wait for routes list to finish loading before capturing or tapping a route.
        for (let i = 0; i < 12; i++) {
          await sleep(500)
          if (!(await wda.hasLabel('Loading routes'))) break
        }
        await save('drives', 600)
        if (want('drive-playback')) {
          await wda.tapLabel('engaged', { contains: true, maxScrolls: 0, fallbackNorm: [500, 410] })
          await save('drive-playback', 3500)
          await wda.goBack()
        }
        await wda.returnHome()
      }

      // --- 3. Settings & tools ---
      const settingsTargets: Array<[string, string, number]> = [
        ['controls', 'Controls', 1000],
        ['network', 'Network', 1200],
        ['software', 'Software', 1200],
        ['app-settings', 'App settings', 800],
        ['developer', 'Developer settings', 1000],
        ['parameters', 'Parameters', 1500],
        ['terminal', 'Terminal', 2200],
        ['cabana', 'Cabana', 3500],
      ]
      const needsSettings = want('settings') || want('access') || want('share-access') || settingsTargets.some(([id]) => want(id))

      if (needsSettings) {
        await wda.returnHome()
        await wda.revealHomeSheet()
        await wda.tapLabel('Settings', { maxScrolls: 1, scrollFromY: 880 })
        await save('settings', 900)

        for (const [id, label, settleMs] of settingsTargets) {
          if (!want(id)) continue
          if (id === 'cabana' && useDragon && opts.dragonHost) {
            // Turn ignition on briefly so Cabana shows live CAN signals.
            dragonCtl(opts.dragonHost, ['ignition', 'on'])
            dragonCtl(opts.dragonHost, ['gear', 'drive'])
            dragonCtl(opts.dragonHost, ['speed', '55'])
            await sleep(2000)
          }
          const ok = await wda.tapLabel(label, { maxScrolls: 3 })
          if (!ok) {
            console.warn(`  [skip] Could not find "${label}" on Settings page`)
            continue
          }
          await save(id, id === 'cabana' ? 5000 : settleMs)
          await wda.goBack()
          if (id === 'cabana' && useDragon && opts.dragonHost) {
            dragonCtl(opts.dragonHost, ['reset'])
          }
          await sleep(500)
        }

        // --- 4. Access & Share access ---
        if (want('access') || want('share-access')) {
          // Scroll Settings back to top before locating Access.
          await wda.swipeNorm(500, 320, 500, 780, 260)
          const ok = await wda.tapLabel('Access', { maxScrolls: 2 })
          if (ok) {
            await save('access', 900)
            if (want('share-access')) {
              const shared = await wda.tapLabel('Share access', { contains: true, maxScrolls: 2 })
              if (shared) {
                await save('share-access', 1000)
                await wda.goBack()
              }
            }
            await wda.goBack()
          }
        }
        await wda.returnHome()
      }
    } finally {
      if (useDragon && opts.dragonHost) {
        dragonCtl(opts.dragonHost, ['reset'])
      }
    }

    if (opts.docPath && captured.length > 0) {
      const ext = opts.format === 'png' ? 'png' : 'webp'
      const sections = new Map<string, ShotMeta[]>()
      for (const shot of captured) {
        const list = sections.get(shot.section) ?? []
        list.push(shot)
        sections.set(shot.section, list)
      }
      const lines = [
        '---',
        'title: iOS screenshots',
        'description: Every screen of the Asius iOS app, captured on a real iPhone.',
        '---',
        '',
        'Captured directly from the native Asius iOS app on an iPhone paired to an Asius v0 device.',
        '',
      ]
      for (const [section, list] of sections) {
        lines.push(`## ${section}`, '')
        for (const shot of list) {
          lines.push(`![${shot.description}](/app-screenshots/${opts.prefix}${shot.id}.${ext})`, '')
        }
      }
      writeFileSync(opts.docPath, lines.join('\n'))
      console.log(`Wrote gallery page ${opts.docPath}`)
    }

    console.log(`Done: captured ${captured.length} iOS screenshots in ${opts.outDir}`)
  } finally {
    cleanup()
  }
}

await main()
