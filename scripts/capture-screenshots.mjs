// Capture WebP screenshots of all Asius app screens on PC using the demo device and simulated native Bluetooth UI.
// Usage: bun run --cwd app screenshots:docs   (or APP_URL=http://127.0.0.1:4100 node app/scripts/capture-screenshots.mjs)
// Writes WebP images to site/public/app-screenshots/ and pure Markdown to site/src/docs/app/screenshots.mdx.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import QRCode from 'qrcode'

const here = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(here, '..')
const repoDir = resolve(appDir, '..')
const outDir = resolve(process.env.SCREENSHOT_OUT_DIR || resolve(repoDir, 'site/public/app-screenshots'))
const docPath = resolve(process.env.SCREENSHOT_DOC || resolve(repoDir, 'site/src/docs/app/screenshots.mdx'))
const VIEWPORT = { width: 390, height: 844 }
const SCALE = 2

const SHOTS = [
  // Pairing
  { id: 'welcome', section: 'Pairing', title: 'Welcome', description: 'Start screen with Bluetooth pairing, QR code sharing, and an interactive demo device.' },
  { id: 'pair-bluetooth', section: 'Pairing', title: 'Pair over Bluetooth', description: 'Four-step Bluetooth LE pairing with LED status guide and button confirmation on the device.' },

  // Setup
  { id: 'setup-wifi', section: 'Setup', title: 'Connect to Wi-Fi', description: 'First-run step on a fresh device to join a Wi-Fi network before downloading software.' },
  { id: 'setup-software', section: 'Setup', title: 'Choose software', description: 'Pick openpilot or any other Git repository and branch to install onto the device.' },
  { id: 'setup-terms', section: 'Setup', title: 'Software terms', description: 'Review and accept the installed program terms before first use.' },
  { id: 'setup-lights', section: 'Setup', title: 'Device lights', description: 'Visual guide showing what each front light bar color and blink pattern means.' },
  { id: 'setup-cabin-check', section: 'Setup', title: 'Driver monitoring check', description: 'Verifies that the cabin camera sees the driver clearly before finishing setup.' },
  { id: 'setup-cabin-data', section: 'Setup', title: 'Cabin camera data', description: 'Optional privacy toggles for cabin video recording and sharing data with Asius.' },

  // Driving & navigation
  { id: 'home-map', section: 'Driving & navigation', title: 'Home (Map)', description: 'Main driving screen with live map, speed limit, driver monitoring, search, personality, and device info.' },
  { id: 'home-camera', section: 'Driving & navigation', title: 'Home (Live camera)', description: 'Live WebRTC H.264 camera stream with road, wide, and driver lenses plus path overlays.' },
  { id: 'navigation-search', section: 'Driving & navigation', title: 'Destination search', description: 'Address search and recent destination shortcuts synced with the device.' },
  { id: 'navigation-route', section: 'Driving & navigation', title: 'Active navigation', description: 'Turn-by-turn guidance banner, route line, ETA, and distance sent directly to the device.' },

  // Drives & recordings
  { id: 'drives', section: 'Drives & recordings', title: 'Drives list', description: 'Browse recorded drives with distance, duration, map preview, and preserved filter.' },
  { id: 'drive-playback', section: 'Drives & recordings', title: 'Drive playback', description: 'Watch recorded drives with driving path overlays, telemetry graphs, and timeline scrubbing.' },

  // Settings & developer tools
  { id: 'settings', section: 'Settings & tools', title: 'Settings', description: 'Central menu for Controls, Network, Access, Software, App settings, and Developer tools.' },
  { id: 'controls', section: 'Settings & tools', title: 'Controls', description: 'Driving personality, device name, openpilot toggles, calibration status, and power actions.' },
  { id: 'network', section: 'Settings & tools', title: 'Network', description: 'Connected Wi-Fi status, compact network usage toggle, nearby networks, and Tailscale.' },
  { id: 'software', section: 'Settings & tools', title: 'Software', description: 'Installed program status, branch selector, software updates, VamOS updates, and factory reset.' },
  { id: 'developer', section: 'Settings & tools', title: 'Developer settings', description: 'Device public key, GitHub SSH keys, USB/UART password toggle, and onboarding reset.' },
  { id: 'parameters', section: 'Settings & tools', title: 'Parameters', description: 'Searchable live parameter editor with inline toggles, text inputs, and read-only values.' },
  { id: 'terminal', section: 'Settings & tools', title: 'Terminal', description: 'In-app SSH terminal connected directly to the device.' },
  { id: 'cabana', section: 'Settings & tools', title: 'Cabana', description: 'Live CAN bus signal viewer and DBC decoder streamed from the device.' },
  { id: 'app-settings', section: 'Settings & tools', title: 'App settings', description: 'Theme, distance units, app public key, custom API server URL, and app key reset.' },
  // Access: share the device with more apps. Each app has a role.
  { id: 'access', section: 'Access', title: 'Access', description: 'Share device access by QR code, set the role of each authorized app, and revoke apps.' },
  { id: 'access-share-qr', section: 'Access', title: 'Share by QR code', description: 'An app with full access chooses the role, then shows a one-time code for the other app to scan.' },
  { id: 'access-approve', section: 'Access', title: 'Allow access', description: 'After the scan, the app with full access chooses the role of the other app: full access, view and navigate, or recordings only.' },
  { id: 'pair-qr', section: 'Access', title: 'Show QR code', description: 'A new app (for example a car screen) shows this code. An app with full access scans it and chooses the role.' },
  { id: 'pair-scan', section: 'Access', title: 'Scan QR code', description: 'Scan the code that an app with full access shows. That app chose the role of this app.' },
]

const shotById = new Map(SHOTS.map((shot) => [shot.id, shot]))
const captured = new Map()

function encodeWebp(pngBuffer, destPath) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-vcodec', 'png', '-i', 'pipe:0', '-c:v', 'libwebp', '-quality', '88', '-compression_level', '5', destPath], {
    input: pngBuffer,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (result.status !== 0) throw new Error(`ffmpeg webp failed for ${destPath}: ${result.stderr.toString()}`)
}

/** A one-frame Y4M video of a screen-pairing QR code (https://app.asius.ai/pair/approve#screen=<key>.<request>). */
async function qrCameraFile(blank = false) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  const bytes = randomBytes(32)
  let value = BigInt(`0x${bytes.toString('hex')}`)
  let key = ''
  while (value > 0n) {
    key = alphabet[Number(value % 58n)] + key
    value /= 58n
  }
  const url = `https://app.asius.ai/pair/approve#screen=${key}.${randomBytes(32).toString('hex')}`
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' })
  const width = 640
  const height = 480
  const scale = Math.floor(400 / (modules.size + 8))
  const side = (modules.size + 8) * scale
  const left = Math.floor((width - side) / 2)
  const top = Math.floor((height - side) / 2)
  const luma = Buffer.alloc(width * height, 60)
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const row = Math.floor(y / scale) - 4
      const column = Math.floor(x / scale) - 4
      const dark = !blank && row >= 0 && column >= 0 && row < modules.size && column < modules.size && modules.get(row, column)
      luma[(top + y) * width + left + x] = blank ? 60 : dark ? 16 : 235
    }
  const chroma = Buffer.alloc((width / 2) * (height / 2) * 2, 128)
  const path = resolve(tmpdir(), `asius-${blank ? 'blank' : 'qr'}-camera-${process.pid}.y4m`)
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), luma, chroma]))
  return path
}

async function saveShot(page, id) {
  const meta = shotById.get(id)
  assert(meta, `Unknown screenshot id: ${id}`)
  await page.evaluate(() => document.fonts?.ready)
  await page.waitForTimeout(250)
  const png = await page.screenshot({ type: 'png' })
  const outPath = resolve(outDir, `${id}.webp`)
  encodeWebp(png, outPath)
  captured.set(id, { ...meta, image: `/app-screenshots/${id}.webp`, width: VIEWPORT.width * SCALE, height: VIEWPORT.height * SCALE })
  console.log(`captured ${id}.webp`)
}

async function ensureDevServer() {
  if (process.env.APP_URL) return { url: process.env.APP_URL.replace(/\/$/, ''), stop: () => {} }
  const port = 4118
  const url = `http://127.0.0.1:${port}`
  const proc = spawn('bun', ['run', '--bun', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: appDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  proc.stdout.on('data', (chunk) => {
    logs += chunk.toString()
  })
  proc.stderr.on('data', (chunk) => {
    logs += chunk.toString()
  })
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${url}/`)
      if (res.ok) return { url, stop: () => proc.kill('SIGTERM') }
    } catch {
      // Wait for Vite startup.
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  proc.kill('SIGTERM')
  throw new Error(`Timed out waiting for Vite on ${url}:\n${logs}`)
}

async function installRoutes(page) {
  // Forward Mapbox requests with the allowed app.asius.ai Referer so real map tiles and road-snapped directions render on localhost.
  await page.route('https://api.mapbox.com/**', async (route) => {
    const req = route.request()
    const headers = { ...req.headers(), referer: 'https://app.asius.ai/' }
    delete headers.origin
    try {
      const response = await route.fetch({ headers })
      await route.fulfill({ response })
    } catch {
      await route.abort()
    }
  })

  // Enable native Bluetooth UI on PC without changing app source code.
  await page.route(/\/src\/core\/web-client\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    assert(/native\s*=\s*false/.test(body), 'Expected native flag in web-client.ts')
    await route.fulfill({
      response,
      body: body.replace(/native\s*=\s*false/, 'native = true; persist() { return Promise.resolve(); }'),
    })
  })

  // Expose demoClient and report Bluetooth connected so Bluetooth indicators show in the header too.
  await page.route(/\/src\/demo-client\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    assert(body.includes('return new Proxy(client,'), 'Expected Proxy in demo-client.ts')
    const patched = body
      .replace(
        /client\.ontransportchange\?\.\(\{\s*kind:\s*"web",\s*connected:\s*device\.connected,\s*connecting:\s*false\s*\}\)/,
        'client.ontransportchange?.({ kind: "web", connected: device.connected, connecting: false }); client.ontransportchange?.({ kind: "bluetooth", peer: DEMO_DEVICE_PUBLIC_KEY, connected: device.connected, connecting: false })',
      )
      .replace('return new Proxy(client,', 'return window.demoClient = new Proxy(client,')
    await route.fulfill({ response, body: patched })
  })
}

await mkdir(outDir, { recursive: true })
const server = await ensureDevServer()
// The device app's fake camera shows a screen-pairing QR code, as another phone would show it.
// The new app's camera shows no code yet, so its scan page waits.
const launch = async (video) =>
  chromium.launch({
    headless: true,
    args: [
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${video}`,
    ],
  })
const browser = await launch(await qrCameraFile())
const pairingBrowser = await launch(await qrCameraFile(true))

try {
  // 1. Unpaired native screens: Welcome, Pair over Bluetooth, Pair with QR code.
  const pairingContext = await pairingBrowser.newContext({ viewport: VIEWPORT, deviceScaleFactor: SCALE, serviceWorkers: 'block', colorScheme: 'dark', reducedMotion: 'reduce' })
  const pairingPage = await pairingContext.newPage()
  await installRoutes(pairingPage)
  await pairingPage.goto(`${server.url}/`)
  await pairingPage.getByRole('heading', { name: 'Welcome to Asius' }).waitFor()
  await pairingPage.getByRole('button', { name: /Pair over Bluetooth/ }).waitFor()
  await saveShot(pairingPage, 'welcome')

  await pairingPage.getByRole('button', { name: /Pair over Bluetooth/ }).click()
  await pairingPage.getByRole('heading', { name: 'Pair over Bluetooth' }).waitFor()
  await saveShot(pairingPage, 'pair-bluetooth')

  await pairingPage.goto(`${server.url}/pair/phone`)
  await pairingPage.getByText('Creating QR code...').waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {})
  await pairingPage.locator('img[src^="data:image/"], canvas').first().waitFor({ timeout: 10000 }).catch(() => {})
  await pairingPage.waitForTimeout(300)
  await saveShot(pairingPage, 'pair-qr')

  // A new app scans a code: the camera shows no code yet.
  await pairingContext.grantPermissions(['camera'])
  await pairingPage.goto(`${server.url}/pair/qr`)
  await pairingPage.locator('video').first().waitFor({ timeout: 10000 }).catch(() => {})
  await pairingPage.waitForTimeout(1500)
  await saveShot(pairingPage, 'pair-scan')
  await pairingContext.close()
  await pairingBrowser.close()

  // 2. Demo device screens: Home, Camera, Navigation, Drives, Playback, Settings, Developer, Setup flows.
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: SCALE, serviceWorkers: 'block', colorScheme: 'dark', reducedMotion: 'reduce' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await installRoutes(page)

  await page.goto(`${server.url}/pair/demo`)
  await page.waitForFunction(() => !!window.demoClient)
  const demoId = await page.evaluate(() => location.pathname.split('/').filter(Boolean)[0])
  await page.locator('.navigation-map[data-loaded="true"]').waitFor({ timeout: 25000 }).catch(() => {})
  await page.getByRole('textbox', { name: 'Search destinations' }).waitFor()
  await page.waitForTimeout(1500)
  await saveShot(page, 'home-map')

  // Live camera: wait for WebRTC video frame to decode and overlay to clear.
  await page.getByRole('button', { name: 'Camera', exact: true }).click()
  await page.getByText('Connecting camera').waitFor({ state: 'hidden', timeout: 25000 }).catch(() => {})
  await page.waitForTimeout(1500)
  await saveShot(page, 'home-camera')

  // Back to Map -> Navigation search -> Active route
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.waitForTimeout(400)
  await page.getByRole('textbox', { name: 'Search destinations' }).click()
  await page.getByRole('button', { name: /Seaplane Harbour/ }).waitFor()
  await saveShot(page, 'navigation-search')

  await page.getByRole('button', { name: /Seaplane Harbour/ }).click()
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.getByLabel('Next turn', { exact: true }).waitFor()
  await page.waitForTimeout(1200)
  await saveShot(page, 'navigation-route')
  await page.getByRole('button', { name: 'End route', exact: true }).click()
  await page.waitForTimeout(400)

  // Drives list & Drive playback
  await page.getByRole('navigation', { name: 'Device shortcuts' }).getByRole('button', { name: 'Drives' }).click()
  await page.locator('.route-selector-list button').first().waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  await saveShot(page, 'drives')

  await page.locator('.route-selector-list button').first().click()
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    const c = document.querySelector('.route-viewer canvas, canvas')
    return (v && v.readyState >= 2) || (c && c.width > 0)
  }, { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(2000)
  await saveShot(page, 'drive-playback')

  // Return to Home -> Settings menu (in-SPA history back keeps the live demo device active)
  await page.goBack()
  await page.locator('.route-selector-list button').first().waitFor()
  await page.goBack()
  await page.getByRole('navigation', { name: 'Device shortcuts' }).getByRole('button', { name: 'Settings' }).waitFor()
  await page.getByRole('navigation', { name: 'Device shortcuts' }).getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Controls', exact: true }).waitFor()
  await saveShot(page, 'settings')

  const openSetting = async (name, ready, shotId, waitMs = 500) => {
    await page.getByRole('button', { name, exact: true }).click()
    if (ready) await ready()
    await page.waitForTimeout(waitMs)
    await saveShot(page, shotId)
    await page.goBack()
    await page.getByRole('button', { name: 'Controls', exact: true }).waitFor()
  }

  await openSetting('Controls', () => page.getByLabel('Device name').waitFor(), 'controls')
  await openSetting('Network', () => page.getByRole('region', { name: 'Wi-Fi' }).waitFor(), 'network')
  await openSetting('Access', () => page.getByRole('button', { name: /Show QR/ }).waitFor(), 'access')


  await openSetting('App settings', () => page.getByRole('heading', { name: 'App settings' }).waitFor(), 'app-settings')
  await openSetting('Parameters', () => page.getByRole('searchbox', { name: 'Search parameters' }).waitFor(), 'parameters', 800)
  await openSetting(
    'Cabana',
    async () => {
      await page.getByText('Connecting to CAN...').waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {})
      await page.waitForFunction(() => document.querySelectorAll('tbody tr, [role="row"]').length > 2, { timeout: 15000 }).catch(() => {})
    },
    'cabana',
    1200,
  )

  // Park the demo car so parked-only pages (Software, Developer, Terminal, Setup) show enabled controls.
  await page.evaluate(async (id) => {
    await window.demoClient.callMethod(id, 'saveParams', { params: { DemoDriving: false } })
  }, demoId)
  await page.waitForTimeout(400)

  // The app with device access scans the other app's code and asks before it shares access.
  await context.grantPermissions(['camera'])
  await page.getByRole('button', { name: 'Access', exact: true }).click()
  await page.getByRole('button', { name: /Scan QR/ }).click()
  await page.getByRole('button', { name: 'Allow access' }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(300)
  await saveShot(page, 'access-approve')
  await page.goBack()
  await page.goBack()
  await page.getByRole('button', { name: 'Controls', exact: true }).waitFor()

  // The app with full access chooses a role and shows a one-time code.
  await page.getByRole('button', { name: 'Access', exact: true }).click()
  await page.getByRole('button', { name: /Show QR/ }).click()
  await page.getByLabel('Access', { exact: true }).waitFor()
  await page.locator('.setup-step-media').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(500)
  await saveShot(page, 'access-share-qr')
  await page.goBack()
  await page.goBack()
  await page.getByRole('button', { name: 'Controls', exact: true }).waitFor()

  await openSetting('Software', () => page.getByRole('region', { name: 'Installed software' }).waitFor(), 'software')
  await openSetting('Developer settings', () => page.getByLabel('GitHub SSH keys', { exact: true }).waitFor(), 'developer')
  await openSetting(
    'Terminal',
    async () => {
      await page.getByRole('button', { name: /^(Connect|Connecting…)$/ }).waitFor({ state: 'hidden', timeout: 10000 })
      await page.locator('.xterm-helper-textarea').pressSequentially('uname -a')
      await page.locator('.xterm-helper-textarea').press('Enter')
    },
    'terminal',
    500,
  )

  // Return to Home for Setup flows on the demo device:
  await page.goBack()
  await page.getByRole('textbox', { name: 'Search destinations' }).waitFor()

  // A) Program onboarding (resetOnboarding -> terms -> cabin check -> cabin data)
  await page.evaluate(async (id) => {
    await window.demoClient.callMethod(id, 'resetOnboarding')
  }, demoId)
  await page.getByRole('heading', { name: 'openpilot terms' }).waitFor()
  await saveShot(page, 'setup-terms')

  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Accept and continue' }).click()
  await page.getByRole('heading', { name: 'Welcome to openpilot' }).waitFor()
  for (let i = 0; i < 4; i++) {
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.waitForTimeout(200)
  }
  await page.getByRole('heading', { name: 'Device lights' }).waitFor()
  await saveShot(page, 'setup-lights')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('heading', { name: 'Driver monitoring check' }).waitFor()
  await page.getByText('Face detected').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1000)
  await saveShot(page, 'setup-cabin-check')

  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('heading', { name: 'Cabin camera data' }).waitFor()
  await saveShot(page, 'setup-cabin-data')

  // B) Stock VamOS two-step setup (Connect to Wi-Fi -> Choose software)
  await page.evaluate(async (id) => {
    await window.demoClient.callMethod(id, 'uninstallSoftware')
  }, demoId)
  await page.getByRole('heading', { name: 'Connect to Wi-Fi' }).waitFor()
  await page.waitForTimeout(600)
  await saveShot(page, 'setup-wifi')

  await page.getByRole('button', { name: /Continue/ }).click()
  await page.getByRole('heading', { name: 'Choose software' }).waitFor()
  await page.getByRole('combobox', { name: 'Branch' }).waitFor()
  await page.waitForTimeout(300)
  await saveShot(page, 'setup-software')

  assert.deepEqual(errors, [], `Page errors during screenshot capture: ${errors.join('; ')}`)

  const ordered = SHOTS.map((shot) => captured.get(shot.id)).filter(Boolean)
  if (ordered.length !== SHOTS.length) {
    const missing = SHOTS.filter((s) => !captured.has(s.id)).map((s) => s.id)
    throw new Error(`Missing screenshots: ${missing.join(', ')}`)
  }
  const escapeAlt = (text) => text.replace(/[[\]]/g, '\\$&')
  const lines = [
    '---',
    'title: Screenshots',
    'description: Every screen of the Asius app, captured from the demo device.',
    '---',
    '',
    'Every screen of the Asius app, from Bluetooth pairing and first-run setup to live video, navigation, recordings, and developer tools. You can also try the interactive demo at [app.asius.ai/pair/demo](https://app.asius.ai/pair/demo).',
    '',
  ]
  let currentSection = ''
  for (const shot of ordered) {
    if (shot.section !== currentSection) {
      currentSection = shot.section
      lines.push(`## ${currentSection}`, '')
    }
    lines.push(`![${escapeAlt(shot.description)}](${shot.image})`, '')
  }
  await mkdir(dirname(docPath), { recursive: true })
  await writeFile(docPath, `${lines.join('\n')}`)
  console.log(`Wrote ${ordered.length}/${SHOTS.length} screenshots to ${outDir} and Markdown doc to ${docPath}`)
} finally {
  await browser.close()
  server.stop()
}
