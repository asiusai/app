import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const errors = []
  const requests = []
  await context.route('**/server-settings-test', (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root" style="max-width:480px;padding:24px"></div><script type="module" src="/server-settings-fixture.js"></script>' }))
  await context.route('**/server-settings-fixture.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
const entry = await (await fetch('/src/index.tsx')).text();
const modulePath = name => entry.split('"').find(part => part.startsWith('/node_modules/.vite/') && part.includes('/' + name + '.js?'));
const React = (await import(modulePath('react'))).default;
const {createRoot} = (await import(modulePath('react-dom_client'))).default;
await import('/src/index.css');
const {ServerSettings} = await import('/src/server-settings.tsx');
window.servers = (await import('/src/server-urls.ts')).serverUrls;
window.relay = (await import('/src/app-state.ts')).RELAY_WS_URL;
const {loadWebIdentity} = await import('/src/core/web-identity.ts');
const {WebAppClient} = await import('/src/core/web-client.ts');
window.client = WebAppClient.fromIdentity(await loadWebIdentity());
window.storageClient = (await import('/src/storage-client.ts')).storageClient;
createRoot(document.getElementById('root')).render(React.createElement(ServerSettings));
`,
    }),
  )
  await context.route('https://storage.example:8443/**', async (route) => {
    requests.push({ url: route.request().url(), headers: await route.request().allHeaders() })
    await route.fulfill({ contentType: 'application/json', body: '{}' })
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error.message)
  })
  await page.goto(`${origin}/server-settings-test`)
  await page.getByLabel('API URL').waitFor()
  const defaults = await page.evaluate(() => window.servers)
  const identity = await page.evaluate(() => window.client.publicKey)
  const other = await context.newPage()
  await other.goto(`${origin}/server-settings-test`)
  await other.getByLabel('API URL').waitFor()

  await page.getByLabel('Storage URL').fill('http://storage.example')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'https://' }).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('asius-server-urls')), null)

  await page.getByLabel('API URL').fill('https://api.example:8443/')
  await page.getByLabel('Storage URL').fill('https://storage.example:8443/')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForFunction(() => window.servers?.storage === 'https://storage.example:8443' && window.relay === 'wss://api.example:8443' && window.client)
  await other.waitForFunction(() => window.servers?.storage === 'https://storage.example:8443')
  assert.equal(await page.evaluate(() => window.relay), 'wss://api.example:8443')
  assert.equal(await page.evaluate(() => window.client.publicKey), identity)
  await page.evaluate(() => window.client.authenticatedRequest('storage', '/v1/device/routes').then((response) => response.json()))
  assert.equal(requests[0].url, 'https://storage.example:8443/v1/device/routes')
  const proof = JSON.parse(Buffer.from(requests[0].headers.authorization.slice(5), 'base64url'))
  assert.equal(proof.identity, identity)
  assert.equal(proof.path, '/v1/device/routes')
  assert.ok(proof.signature)

  await context.route('https://api.example:8443/v1/devices/*/storage', (route) => {
    const owner = new URL(route.request().url()).pathname.split('/')[3]
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ storage: owner === identity ? 'https://first.storage.example' : 'https://second.storage.example' }) })
  })
  const selected = []
  await context.route('https://*.storage.example/**', async (route) => {
    selected.push({ url: route.request().url(), headers: await route.request().allHeaders() })
    await route.fulfill({ contentType: 'application/json', body: '{"preserved":true}' })
  })
  await page.evaluate(async () => {
    for (const owner of [window.client.publicKey, 'other-device']) {
      const storage = await window.storageClient(window.client, owner)
      await storage.setRoutePreserved(owner, '00000001--0123456789', true)
    }
  })
  assert.equal(new URL(selected[0].url).origin, 'https://first.storage.example')
  assert.equal(new URL(selected[1].url).origin, 'https://second.storage.example')
  for (const request of selected) {
    const signed = JSON.parse(Buffer.from(request.headers.authorization.slice(5), 'base64url'))
    assert.equal(signed.identity, identity)
    assert.equal(signed.path, new URL(request.url).pathname)
  }

  await page.getByLabel('API URL').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.screenshot({ path: '/tmp/opencode/asius-server-settings.png', fullPage: true })
  await page.getByRole('button', { name: 'Use defaults' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForFunction((storage) => window.servers?.storage === storage, defaults.storage)
  await other.waitForFunction((storage) => window.servers?.storage === storage, defaults.storage)
  assert.deepEqual(await page.evaluate(() => window.servers), defaults)
  assert.deepEqual(errors, [])
  console.log('Server settings: validation, persistence, reload, other tabs, per-device storage authentication and mobile layout passed.')
} finally {
  await browser.close()
}
