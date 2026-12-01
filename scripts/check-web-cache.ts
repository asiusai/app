import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

// Run after `bun run --cwd app build --manifest`. Exercise the generated production worker.
const dist = resolve(import.meta.dir, '../dist')
const worker = await Bun.file(resolve(dist, 'sw.js')).text()
const manifest = await Bun.file(resolve(dist, '.vite/manifest.json')).json()
const critical = ['index.html', 'src/browser-ssh.tsx', 'src/network-page.tsx', 'src/controls-page.tsx', 'src/access-page.tsx', 'src/pairing-page.tsx', 'src/parameter-editor.tsx']
const offlineFiles = new Set<string>()
function include(key: string) {
  const entry = manifest[key]
  assert(entry, `Missing build entry: ${key}`)
  if (offlineFiles.has(entry.file)) return
  offlineFiles.add(entry.file)
  for (const css of entry.css ?? []) offlineFiles.add(css)
  for (const dependency of entry.imports ?? []) include(dependency)
}
critical.forEach(include)
const optional = Object.values(manifest).find((entry: any) => entry.file.startsWith('assets/dbc/')) as { file: string }
assert(optional, 'The build must contain an optional CAN database')
assert(!worker.includes(`url:"${optional.file}"`), 'CAN databases must not enter the initial cache')
const indexRevision = worker.match(/url:"index\.html",revision:"([^"]+)"/)?.[1]
assert(indexRevision, 'The generated worker must precache the app document')
let document = 'Cached build'
let revision = indexRevision
let status = 200
let delay = 0
let documentReads = 0
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/cabana/')) return new Response('Cabana stays separate')
    if (path === '/sw.js') return new Response(worker.replace(indexRevision, revision), { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' } })
    const file = Bun.file(resolve(dist, `.${path}`))
    if (path !== '/index.html' && (await file.exists())) return new Response(file)
    documentReads++
    if (delay) await Bun.sleep(delay)
    return new Response(`<h1>${document}</h1>`, { status, headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' } })
  },
})
const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const origin = `http://localhost:${server.port}`
  await page.goto(origin)
  await page.evaluate(async () => {
    localStorage.setItem('paired-device', 'preserved')
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
  })
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  document = 'Latest build'
  for (const path of ['/', '/index.html', '/device/settings']) {
    const reads = documentReads
    await page.goto(origin + path)
    assert.equal(await page.locator('h1').innerText(), 'Cached build', `${path} uses the installed app`)
    assert.equal(documentReads, reads, 'Startup does not fetch another app document')
  }
  status = 503
  await page.goto(origin + '/device/settings')
  assert.equal(await page.locator('h1').innerText(), 'Cached build', 'Server failure retains access')
  status = 200
  await context.setOffline(true)
  await page.goto(origin + '/device/settings')
  assert.equal(await page.locator('h1').innerText(), 'Cached build', 'Offline access uses the cached app')
  for (const file of offlineFiles) {
    assert(await page.evaluate(async (file) => (await fetch('/' + file)).ok, file), `${file} remains available offline`)
  }
  await context.setOffline(false)
  await page.evaluate(async (file) => {
    const response = await fetch('/' + file)
    if (!response.ok) throw Error('Optional asset download failed')
    await response.arrayBuffer()
  }, optional.file)
  await page.waitForFunction(async (file) => !!(await (await caches.open('optional-app-assets')).match('/' + file)), optional.file)
  await context.setOffline(true)
  assert(await page.evaluate(async (file) => (await fetch('/' + file)).ok, optional.file), 'Downloaded optional assets work offline')
  await context.setOffline(false)
  delay = 6000
  await page.goto(origin + '/device/settings', { timeout: 2000 })
  assert.equal(await page.locator('h1').innerText(), 'Cached build', 'Slow internet does not delay startup')
  delay = 0

  // A new worker installs the complete revision before replacing the running build.
  revision = 'next-build'
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    const changed = new Promise<void>((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }))
    await registration!.update()
    await changed
  })
  await page.goto(origin + '/device/settings')
  assert.equal(await page.locator('h1').innerText(), 'Latest build', 'Updated worker serves the new app')
  assert.equal(await page.evaluate(() => localStorage.getItem('paired-device')), 'preserved')
  await context.setOffline(true)
  await page.reload()
  assert.equal(await page.locator('h1').innerText(), 'Latest build', 'Updated app remains available offline')
  await context.setOffline(false)
  await page.goto(origin + '/cabana/test')
  assert.equal(await page.locator('body').innerText(), 'Cabana stays separate')
  console.log('Passed: cached startup, offline access, slow network, background update, stored data, Cabana isolation')
} finally {
  await browser.close()
  server.stop(true)
}
