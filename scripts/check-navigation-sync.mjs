import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4113'
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, serviceWorkers: 'block' })
const calls = []
const errors = []
context.setDefaultTimeout(10000)
let selected, revision, packed, navigation = { status: 'idle' }
let started = true
let rejectStart = true
const place = { latitude: 59.4162, longitude: 24.7985, name: 'Airport', address: 'Tallinn' }
function plan(name = 'Airport Road', index = 0) {
  const plan = { distance: 4200, duration: 600, geometry: { coordinates: [[24.7536, 59.437], [24.765 + index * .01, 59.43 + index * .01], [24.7985, 59.4162]] }, legs: [{steps: [
    {distance: 2600, duration: 360, maneuver: {instruction: 'Head south', type: 'depart'}},
    {distance: 1600, duration: 240, maneuver: {instruction: name, type: 'turn', modifier: 'right'}},
    {distance: 0, duration: 0, maneuver: {instruction: 'Arrive', type: 'arrive'}},
  ]}] }
  return plan
}
function route(name = 'Airport Road', index = 0) {
  packed = gzipSync(JSON.stringify(plan(name, index)))
  revision = createHash('sha256').update(packed).digest('hex')
  navigation = { status: 'ready', destination: selected, revision, lastKnown: !started, origin: {latitude: 59.437, longitude: 24.7536} }
}
const previewPacked = gzipSync(JSON.stringify({routes: [plan(), plan('Alternative Road', 1)]}))
const previewRevision = createHash('sha256').update(previewPacked).digest('hex')
const fixture = `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;
window.__vite_plugin_react_preamble_installed__ = true;
const React = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react.js')).default;
const ReactDOM = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react-dom_client.js')).default;
const NavigationHome = (await import('/src/navigation.tsx')).default;
import '/src/index.css';
import '/src/device-workspace.css';
const root = ReactDOM.createRoot(document.getElementById('root'));
const client = { callMethod: (device, method, args) => window.deviceRpc({method, args}) };
async function render() {
  const payload = await window.deviceState();
  root.render(React.createElement('div', {className: 'device-app theme-dark', style: {'--device-header-height': '76px'}}, React.createElement(NavigationHome,
    {client, device:'fixture', home:{connected:true, softwareUpdate:{}, liveState:{...payload, receivedAt:Date.now()}}, active:true, camera:false, search:true, liveCamera:'road', onCycleCamera(){}, onDriverCamera(){}, onNavigate(){}},
    React.createElement('div', {className:'device-home'}))));
}
setInterval(render, 200); render();`
try {
  await context.route('**/src/navigation-map.tsx*', async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace('const markerMotion = new NavigationMarkerMotion();', 'window.routeMap = instance; const markerMotion = new NavigationMarkerMotion();')
    await route.fulfill({response, body})
  })
  await context.exposeBinding('deviceRpc', async ({page}, {method, args}) => {
    calls.push({ page: page.url(), method, args })
    if (method === 'searchNavigation') return {suggestions: [{mapbox_id: 'airport', name: 'Airport', place_formatted: 'Tallinn'}]}
    if (method === 'retrieveNavigationLocation') return place
    if (method === 'getRecentNavigationDestinations') return [place]
    if (method === 'previewNavigation') return {revision:previewRevision, origin:{latitude:59.437, longitude:24.7536}, lastKnown:false}
    if (method === 'setNavigationDestination') {
      if (args?.destination == null) { selected = undefined; navigation = {status:'idle'}; return null }
      const dest = args.destination
      assert.equal(dest.previewRevision, previewRevision)
      // Device methods fail with an RPC error, not a result value
      if (rejectStart) { rejectStart = false; throw new Error('Route preview expired. Refresh the routes.') }
      selected = dest; route(dest.routeIndex ? 'Alternative Road' : 'Airport Road', dest.routeIndex); return null
    }
    if (method === 'getNavigationRoute') {
      // Previews use the same method with preview: true
      const revision = args?.preview ? previewRevision : navigation.revision
      const data = args?.preview ? previewPacked : packed
      assert.equal(args.revision, revision)
      const bytes = data.subarray(args.offset, args.offset + 3072)
      return { revision, offset: args.offset, total: data.length, chunk: bytes.toString('base64'), nextOffset: args.offset + bytes.length, done: args.offset + bytes.length === data.length }
    }
    throw new Error('Unexpected method: ' + method)
  })
  await context.exposeBinding('deviceState', () => ({ navigation, params: {NavDestination:selected}, services: {
    deviceState: {started}, gpsLocation: {hasFix:true, latitude:59.437, longitude:24.7536, speed:0, unixTimestampMillis:Date.now()}
  }}))
  await context.route('**/__route_sync*', r => r.fulfill({contentType:'text/html', body:'<div id="root"></div><script type="module">'+fixture+'</script>'}))
  await context.route('**/v1/nav/**', r => {
    if (/directions|searchbox/.test(r.request().url())) throw new Error('App requested an independent route or search')
    return r.fulfill({json:{version:8, sources:{}, layers:[{id:'background',type:'background',paint:{'background-color':'#222'}}]}})
  })
  const phone = await context.newPage(), tesla = await context.newPage()
  for (const page of [phone, tesla]) page.on('pageerror', e => errors.push(e.message))
  await phone.goto(origin+'/__route_sync?phone'); await tesla.goto(origin+'/__route_sync?tesla')
  await phone.getByRole('textbox', {name:'Search destinations'}).click()
  await phone.getByRole('textbox', {name:'Search destinations'}).fill('airport')
  await phone.getByRole('button', {name:/Airport.*Tallinn/}).first().click()
  await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).first().waitFor()
  assert.equal(selected, undefined)
  assert.equal(calls.filter(c=>c.method==='setNavigationDestination').length, 0)
  assert.equal(await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).first().getAttribute('aria-pressed'), 'true')
  await phone.getByRole('button', {name:'Cancel route preview'}).click()
  await phone.locator('.navigation-route-time').first().waitFor({state:'detached'})
  assert.equal(selected, undefined)
  await phone.getByRole('textbox', {name:'Search destinations'}).click()
  await phone.getByRole('button', {name:/Airport.*Tallinn/}).first().click()
  await phone.locator('.navigation-map[data-alternatives="2"]').waitFor()
  await phone.waitForTimeout(800)
  const linePoint = await phone.evaluate(() => {
    // Halfway along the alternative's first segment: its time label sits on the middle vertex
    const point = window.routeMap.project([24.7643, 59.4385])
    const rect = window.routeMap.getCanvas().getBoundingClientRect()
    const x = point.x + rect.left, y = point.y + rect.top
    return {x, y, canvas:document.elementFromPoint(x, y) === window.routeMap.getCanvas()}
  })
  assert(linePoint.canvas, 'Route line tap must hit the canvas, not a label')
  const camera = await phone.evaluate(() => ({center:window.routeMap.getCenter().toArray(), zoom:window.routeMap.getZoom()}))
  await phone.mouse.click(linePoint.x, linePoint.y)
  await phone.locator('.navigation-map[data-selected-route="1"][data-navigating="false"]').waitFor()
  assert.equal(await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).nth(1).getAttribute('aria-pressed'), 'true')
  await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).first().click()
  await phone.locator('.navigation-map[data-selected-route="0"]').waitFor()
  await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).nth(1).click()
  assert.deepEqual(await phone.evaluate(() => ({center:window.routeMap.getCenter().toArray(), zoom:window.routeMap.getZoom()})), camera)
  await phone.getByRole('button', {name:'Go', exact:true}).click()
  await phone.getByRole('alert').getByText('Route preview expired. Refresh the routes.').waitFor()
  assert.equal(selected, undefined)
  await phone.getByRole('button', {name:'Refresh routes', exact:true}).click()
  await phone.getByRole('button', {name:/^(Recommended|Alternative) route/}).nth(1).click()
  await phone.getByRole('button', {name:'Go', exact:true}).click()
  for (const page of [phone, tesla]) {
    await page.locator('.navigation-map[data-route="true"]').waitFor()
    await page.locator('.navigation-route-time').first().waitFor({state:'detached'})
    // The directions list is gone (8a91565); the next-turn card shows the device route's next street
    await page.getByText('Alternative Road', {exact:true}).waitFor()
  }
  const initialRevision = revision
  assert.equal(new Set(calls.filter(c=>c.method==='getNavigationRoute').map(c=>c.args.revision)).size, 1)
  route('Device rerouted road')
  for (const page of [phone, tesla]) await page.getByText('Device rerouted road', {exact:true}).waitFor()
  assert.notEqual(revision, initialRevision)
  started = false; route('Parked route')
  for (const page of [phone, tesla]) await page.getByText('Parked route', {exact:true}).waitFor()
  await phone.getByRole('button', {name:'End route', exact:true}).click()
  for (const page of [phone, tesla]) await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({passed:true, routeReads:calls.filter(c=>c.method==='getNavigationRoute').length, clients:2, deviceRpcOnly:true, preview:true, alternativeSelected:true, reroute:true, parked:true, cancellation:true}))
} catch (error) {
  console.error(errors)
  for (const page of context.pages()) { console.error(await page.locator('body').innerText()); await page.screenshot({path:'/tmp/asius-route-sync-failure.png'}) }
  throw error
} finally { await browser.close() }
