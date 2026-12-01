// Verify that concurrent development servers cannot replace each other's React bundles.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'

const servers = []
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const browser = await chromium.launch({ headless: true })
const errors = []
const start = async (port, extra = {}) => {
  const server = await createServer({
    root: appRoot,
    configFile: resolve(appRoot, 'vite.config.ts'),
    server: { host: '127.0.0.1', port, strictPort: true },
    optimizeDeps: { force: true, ...extra },
    logLevel: 'error',
  })
  servers.push(server)
  await server.listen()
  return server
}
try {
  const first = await start(4130)
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('http://127.0.0.1:4130/pair/demo')
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  const dependencies = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((url) => /\/deps\/(?:react|chunk-)/.test(url)),
  )
  assert.ok(dependencies.length >= 3, 'Inspect the loaded React dependency modules')
  const before = await Promise.all(dependencies.map(async (url) => (await fetch(url)).text()))

  // Force a different dependency scan while the first page remains open.
  const second = await start(4131, { include: ['react', 'react-dom/client', 'react-router', '@hevcjs/core'] })
  assert.notEqual(first.config.cacheDir, second.config.cacheDir)
  const other = await browser.newPage({ serviceWorkers: 'block' })
  other.on('pageerror', (error) => errors.push(error.message))
  await other.goto('http://127.0.0.1:4131/pair/demo')
  await other.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  const after = await Promise.all(dependencies.map(async (url) => (await fetch(url)).text()))
  assert.deepEqual(after, before, 'The second server must not replace loaded React modules')
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  assert.deepEqual(errors, [])
  console.log('PASS: concurrent Vite servers retain their React bundles; routing and reloads work without hook errors')
} finally {
  await browser.close()
  for (const server of servers.reverse()) await server.close()
}
