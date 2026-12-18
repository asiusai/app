import assert from 'node:assert/strict'
import { chromium } from 'playwright'

// Run against a separate Vite server: TEST_URL=http://localhost:4183 bun scripts/check-service-registration.mjs
const origin = process.env.TEST_URL || 'http://localhost:4183'
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 851 } })
  const errors = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error.message)
  })
  const registry = { registered: false, fail: false, delay: false, pending: [], requests: 0, posts: 0 }
  await page.route('**/v1/registration/**', async (route) => {
    registry.requests++
    if (registry.delay) await new Promise((resolve) => registry.pending.push(resolve))
    await route.fulfill({ status: registry.fail ? 503 : 200, json: { registered: registry.registered } }).catch(() => {})
  })
  await page.route('**/v1/registration', (route) => {
    registry.posts++
    return route.fulfill({ json: { registered: true } })
  })
  await page.route('**/registration-ui-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/registration-ui-fixture.js"></script>',
    }),
  )
  await page.route('**/registration-ui-fixture.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
// Match Vite's per-server dependency cache and module identities.
const hookSource = await (await fetch('/src/use-device-registration.ts')).text();
const entrySource = await (await fetch('/src/index.tsx')).text();
const React = (await import(hookSource.split('"').find(part=>part.includes('/react.js?')))).default;
const {createRoot} = (await import(entrySource.split('"').find(part=>part.includes('/react-dom_client.js?')))).default;
await import('/src/index.css');
const {useDeviceRegistration} = await import('/src/use-device-registration.ts');
const {InternetConnection} = await import('/src/internet-connection.tsx');
const {SetupPages} = await import('/src/onboarding.tsx');
const {DEMO_DEVICE_PUBLIC_KEY} = await import('/src/demo/identity.ts');
window.demo = DEMO_DEVICE_PUBLIC_KEY;
window.calls = [];
const client = {callMethod: async (...args) => { window.calls.push(args); throw new Error('Method not found'); }};
const status = {termsVersion:'2', trainingVersion:'0.2.0', termsAccepted:true, trainingCompleted:true, complete:true};
function Harness() {
  const [device, setDevice] = React.useState('first');
  const [bluetooth, setBluetooth] = React.useState(true);
  const [connected, setConnected] = React.useState(false);
  const [view, setView] = React.useState('routes');
  const registration = useDeviceRegistration(device, true);
  window.state = {registration, device, view, setDevice, setBluetooth, setConnected, setView};
  return React.createElement('main', {className:'p-4'},
    React.createElement('header', {className:'flex items-center justify-between'},
      React.createElement('span', null, 'Asius device'),
      React.createElement(InternetConnection, {key:device+view, connected, bluetoothConnected:bluetooth, registration, onSetup:()=>setView('home')})),
    view === 'home' && registration.registered !== true
      ? React.createElement(SetupPages, {client, device, status, connected:bluetooth, registered:false, registrationRequired:true, onRegistered:registration.complete, onChange:()=>{}})
      : React.createElement('p', {id:'view'}, view));
}
createRoot(document.getElementById('root')).render(React.createElement(Harness));
`,
    }),
  )
  const open = async () => {
    await page.goto(`${origin}/registration-ui-test`)
    await page.waitForFunction(() => window.state && !window.state.registration.checking)
  }
  const icon = () => page.getByRole('button', { name: 'Internet connection', exact: true })

  // A completed driving setup still requires explicit service consent for an unregistered key.
  await open()
  await icon().click()
  await page.getByRole('heading', { name: 'Choose device services' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Accept and continue' }).isEnabled(), false)
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  assert.equal(registry.posts, 0)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Accept and continue' }).click()
  await page.getByRole('alert').filter({ hasText: 'Update the device software' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.calls.map((call) => call[1])), ['setServiceHosts'])
  assert.equal(registry.posts, 0, 'An old device cannot bypass registration')

  // Without Bluetooth, show the requirement; allow setup when Bluetooth connects.
  await open()
  await page.evaluate(() => window.state.setBluetooth(false))
  await icon().click()
  await page.getByText('Activate Asius services', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Continue setup' }).isEnabled(), false)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.evaluate(() => window.state.setBluetooth(true))
  await page.getByRole('button', { name: 'Continue setup' }).click()
  await page.getByRole('heading', { name: 'Choose device services' }).waitFor()

  // Registered devices show network guidance, without restarting service acceptance.
  registry.registered = true
  await open()
  const requests = registry.requests
  await icon().click()
  await page.getByText('Service activation is complete.', { exact: false }).waitFor()
  assert.equal(await page.evaluate(() => window.state.view), 'routes')
  assert.equal(registry.requests, requests)
  await page.evaluate(() => window.state.setConnected(true))
  await page.getByText('Internet connected', { exact: true }).waitFor()

  // Status failures stay distinct from an unregistered key and can be retried.
  registry.registered = false
  registry.fail = true
  await open()
  await icon().click()
  await page.getByText('Cannot check service activation.', { exact: false }).waitFor()
  assert.equal(await page.evaluate(() => window.state.view), 'routes')
  registry.fail = false
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.getByRole('heading', { name: 'Choose device services' }).waitFor()

  // The icon and setup share one in-flight check. Closing must cancel navigation.
  registry.delay = true
  await page.goto(`${origin}/registration-ui-test`)
  await page.waitForFunction(() => window.state?.registration.checking)
  const pendingRequests = registry.requests
  await icon().click()
  await page.getByText('Checking service activation...', { exact: true }).waitFor()
  assert.equal(registry.requests, pendingRequests)
  await page.getByRole('button', { name: 'Close Internet details' }).click({ position: { x: 5, y: 300 } })
  registry.delay = false
  registry.pending.splice(0).forEach((resolve) => resolve())
  await page.waitForFunction(() => window.state.registration.registered === false)
  assert.equal(await page.evaluate(() => window.state.view), 'routes')

  // A delayed old-device response cannot open setup for the next device.
  registry.delay = true
  await icon().click()
  await page.waitForFunction(() => window.state.registration.checking)
  await page.evaluate(() => window.state.setDevice('second'))
  await page.waitForFunction(() => window.state.device === 'second')
  registry.registered = true
  registry.delay = false
  registry.pending.splice(0).forEach((resolve) => resolve())
  await page.waitForFunction(() => window.state.registration.registered === true)
  assert.equal(await page.evaluate(() => window.state.view), 'routes')

  // Activation completion cannot be overwritten by an earlier status response.
  registry.registered = false
  registry.delay = true
  await page.evaluate(() => window.state.setDevice('third'))
  await page.waitForFunction(() => window.state.registration.checking)
  await page.evaluate(() => window.state.registration.complete())
  registry.delay = false
  registry.pending.splice(0).forEach((resolve) => resolve())
  await page.waitForFunction(() => window.state.registration.registered === true)
  await icon().click()
  await page.getByText('Service activation is complete.', { exact: false }).waitFor()

  // Demo, custom servers and Bluetooth-only operation do not request Asius registration.
  for (const urls of [
    { api: '', storage: '' },
    { api: 'https://api.example.com', storage: 'https://storage.example.com' },
  ]) {
    await page.evaluate((value) => localStorage.setItem('asius-server-urls', JSON.stringify(value)), urls)
    const before = registry.requests
    await open()
    await icon().click()
    await page.getByText('Check the device internet connection and your API settings.', { exact: true }).waitFor()
    assert.equal(registry.requests, before)
  }
  await page.evaluate(() => localStorage.removeItem('asius-server-urls'))
  await open()
  await page.evaluate(() => window.state.setDevice(window.demo))
  await page.waitForFunction(() => window.state.device === window.demo)
  const beforeDemo = registry.requests
  await icon().click()
  await page.getByText('Check the device internet connection and your API settings.', { exact: true }).waitFor()
  assert.equal(registry.requests, beforeDemo)
  assert.equal(registry.posts, 0)
  assert.deepEqual(errors, [])
  console.log('Service activation: internet icon, consent, Bluetooth guidance, retry, request sharing, cancellation, device switching, and local/custom services passed.')
} finally {
  await browser.close()
}
