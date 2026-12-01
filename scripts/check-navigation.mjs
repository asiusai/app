import assert from 'node:assert/strict'
import { chromium } from 'playwright'

// Run against Vite. Exercise the real component with delayed device telemetry.
const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, serviceWorkers: 'block' })
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.setDefaultTimeout(10000)
const fixture = `
import React from '/node_modules/.vite/dev-${new URL(origin).port}/deps/react.js';
import ReactDOM from '/node_modules/.vite/dev-${new URL(origin).port}/deps/react-dom_client.js';
import NavigationHome from '/src/navigation.tsx';
import '/src/index.css';
import '/src/device-workspace.css';
const e = React.createElement;
let destination, recent = [], publish = true, connected = true, rejectNext = false, calls = [], generation = 0;
let home = {connected, software: {}, liveState: {receivedAt: Date.now(), params: {}, services: {
  deviceState: {started: true}, gpsLocation: {hasFix: true, latitude: 59.437, longitude: 24.7536, unixTimestampMillis: Date.now()}
}}};
const client = {navigationToken: async () => 'test-proof', callMethod: async (device, method, args) => {
  calls.push(method);
  if (method === 'saveParams') return {NavigationEnabled: 'ok'};
  if (method === 'getRecentNavDestinations') return recent;
  if (method === 'setNavDestination') {
    if (rejectNext) {rejectNext = false; return {success: 0, error: 'Device rejected destination'};}
    destination = args;
    recent = [args, ...recent.filter(p => p.latitude !== args.latitude || p.longitude !== args.longitude)];
    return {success: 1};
  }
  if (method === 'clearNavDestination') {destination = undefined; return {success: 1};}
  return {valid: false};
}};
const root = ReactDOM.createRoot(document.getElementById('root'));
function render() {
  root.render(e('div', {className: 'device-app theme-dark', style: {'--device-header-height': '76px'}},
    e(NavigationHome, {key: generation, client, device: 'fixture', home, networkConnected: connected, active: true, onNavigate() {}, onControls() {}},
      (navigation) => e('div', {className: 'device-home-content', style: {padding: 16}}, e('strong', null, 'openpilot'), navigation))));
}
function refresh() {
  home = {...home, connected, liveState: {...home.liveState, receivedAt: Date.now(), services: {...home.liveState.services,
    gpsLocation: {...home.liveState.services.gpsLocation, unixTimestampMillis: Date.now()}}}};
  render();
}
window.navTest = {
  echo() {home.liveState.params = destination ? {NavDestination: destination} : {}; refresh();},
  freeze() {publish = false;},
  resume() {publish = true; refresh();},
  offline() {connected = false; refresh();},
  online() {connected = true; refresh();},
  reject() {rejectNext = true;},
  ignition(started) {home.liveState.services.deviceState.started = started; refresh();},
  gps(hasFix) {home.liveState.services.gpsLocation.hasFix = hasFix; refresh();},
  position(fraction) {Object.assign(home.liveState.services.gpsLocation, {latitude: 59.437 + (59.43 - 59.437) * fraction, longitude: 24.7536 + (24.765 - 24.7536) * fraction}); refresh();},
  reopen() {generation++; refresh();},
  guidance() {home.liveState.services.navInstruction = {maneuverPrimaryText: 'Airport Road', maneuverType: 'turn', maneuverModifier: 'right', maneuverDistance: 200, distanceRemaining: 1800, timeRemaining: 240}; refresh();},
  calls() {return calls;},
};
setInterval(() => {if (publish) refresh();}, 200);
render();
`
try {
  await page.route('**/src/navigation-map.tsx*', async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace('const markerMotion = new NavigationMarkerMotion();', 'window.navMapTest = {map: instance, marker: carMarker}; const markerMotion = new NavigationMarkerMotion();')
    await route.fulfill({response, body})
  })
  await page.route('**/__navigation_fixture.js', (route) => route.fulfill({ contentType: 'text/javascript', body: fixture }))
  await page.route('**/__navigation_check', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<html><body style="margin:0"><div id="root"></div><script type="module">
      import Refresh from '/@react-refresh';
      Refresh.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import('/__navigation_fixture.js');
    </script></body></html>`,
    }),
  )
  let failPreview = false
  let previewRequests = 0
  let retrieveRequests = 0
  await page.route('**/v1/nav/**', async (route) => {
    const url = route.request().url()
    if (url.includes('/maps/styles/')) return route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#202328' } }] } })
    if (url.includes('/suggest')) return route.fulfill({ json: { suggestions: [{ mapbox_id: 'airport', name: 'Airport', place_formatted: 'Tallinn, Estonia' }] } })
    if (url.includes('/retrieve')) {
      retrieveRequests++
      return route.fulfill({ json: { features: [{ geometry: { coordinates: [24.7985, 59.4162] } }] } })
    }
    if (url.includes('/directions')) {
      previewRequests++
      if (failPreview) {
        failPreview = false
        return route.fulfill({status: 503, json: {error: 'unavailable'}})
      }
      return route.fulfill({
        json: {
          routes: [
            {
              distance: 4200,
              duration: 600,
              legs: [{steps: [
                {distance: 2600, duration: 360, maneuver: {instruction: 'Head south', type: 'depart'}},
                {distance: 1600, duration: 240, maneuver: {instruction: 'Turn right onto Airport Road', type: 'turn', modifier: 'right'}},
                {distance: 0, duration: 0, maneuver: {instruction: 'Arrive at Airport', type: 'arrive'}},
              ]}],
              geometry: {
                coordinates: [
                  [24.7536, 59.437],
                  [24.765, 59.43],
                  [24.7985, 59.4162],
                ],
              },
            },
          ],
        },
      })
    }
    return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') })
  })
  await page.goto(`${origin}/__navigation_check`)
  const search = page.getByRole('textbox', { name: 'Search destinations' })
  const openSearch = page.getByRole('button', { name: 'Search destinations', exact: true })
  const end = page.getByRole('button', { name: 'End route', exact: true })
  const map = page.locator('.navigation-map')
  await openSearch.waitFor()
  await page.locator('.navigation-map[data-loaded="true"]').waitFor()
  await page.setViewportSize({ width: 390, height: 700 })
  await openSearch.click()
  await page.getByText('Loading recent destinations...', {exact: true}).waitFor({state: 'hidden'})
  await page.screenshot({path: '/tmp/asius-search-empty-final.png'})
  assert.equal(await page.locator('.navigation-search button').count(), 0, 'The search input has no X button')
  await search.fill('Airport')
  await page.getByLabel('Search results').waitFor()
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 260 })
    Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 60 })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  const keyboardLayout = await page.locator('.navigation-device-card').evaluate((panel) => {
    const box = panel.getBoundingClientRect()
    const input = panel.querySelector('input').getBoundingClientRect()
    const content = panel.querySelector('.navigation-search-content').getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, inputTop: input.top, resultBottom: content.bottom }
  })
  assert(keyboardLayout.top >= 60 && keyboardLayout.bottom <= 320, 'Search must fit above the keyboard, including a panned visual viewport')
  assert(keyboardLayout.inputTop >= keyboardLayout.top && keyboardLayout.resultBottom <= keyboardLayout.bottom)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.activeElement?.matches('.navigation-search-trigger'))
  assert(await openSearch.evaluate((button) => button === document.activeElement), 'Closing search restores keyboard focus')
  await page.evaluate(() => {
    delete visualViewport.height
    delete visualViewport.offsetTop
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.setViewportSize({ width: 1100, height: 700 })
  const select = async () => {
    await openSearch.click()
    await search.fill('Airport')
    await page.getByLabel('Search results').getByRole('button').click()
  }
  await select()
  await end.waitFor()
  await page.locator('.navigation-map[data-route="true"]').waitFor()
  await page.waitForTimeout(1500)
  assert.equal(await end.isVisible(), true, 'An older telemetry snapshot must not erase an accepted destination')
  assert.equal(await map.getAttribute('data-navigating'), 'true', 'Following starts immediately after destination acceptance')
  await page.evaluate(() => window.navTest.echo())
  await end.click()
  await openSearch.waitFor()
  assert.equal(await map.getAttribute('data-route'), 'false', 'Successful cancellation clears the route before the next snapshot')
  assert.equal(await map.getAttribute('data-navigating'), 'false')
  await page.waitForTimeout(1200)
  assert.equal(await end.count(), 0, 'Delayed telemetry must not restore a cancelled route')
  await page.evaluate(() => window.navTest.echo())
  await page.evaluate(() => window.navTest.reject())
  await select()
  await page.getByRole('alert').filter({ hasText: 'Device rejected destination' }).waitFor()
  assert.equal(await end.count(), 0, 'Rejected commands must not start navigation')
  await page.evaluate(() => window.navTest.offline())
  assert.equal(await page.getByLabel('Search results').getByRole('button').isDisabled(), true)
  await page.evaluate(() => window.navTest.online())
  await page.getByLabel('Search results').getByRole('button').click()
  await end.waitFor()
  await page.evaluate(() => window.navTest.echo())
  await page.evaluate(() => window.navTest.freeze())
  await end.waitFor({ state: 'hidden', timeout: 7000 })
  assert.equal(await map.getAttribute('data-route'), 'false', 'Stale telemetry must not look like current navigation')
  await page.evaluate(() => window.navTest.resume())
  await end.waitFor()
  await page.locator('.navigation-map[data-route="true"]').waitFor()
  await page.locator('.navigation-map[data-navigating="true"]').waitFor({ timeout: 1500 })
  await page.mouse.move(750, 330)
  await page.mouse.down()
  await page.mouse.move(650, 400, { steps: 12 })
  await page.mouse.up()
  await page.locator('.navigation-map[data-following="false"]').waitFor()
  assert.equal(await map.getAttribute('data-following'), 'false')
  await page.waitForTimeout(3500)
  assert.equal(await map.getAttribute('data-following'), 'false')
  await page.locator('.navigation-map[data-following="true"]').waitFor({timeout: 2500})
  assert.equal(await map.getAttribute('data-following'), 'true')
  assert.equal((await page.evaluate(() => window.navTest.calls())).filter((method) => method === 'setNavDestination').length, 3)
  // A restored parked destination must preview without navd or a new selection.
  await page.evaluate(() => {
    window.navTest.ignition(false)
    window.navTest.gps(false)
    localStorage.removeItem('asius-navigation-position:fixture')
    window.navTest.reopen()
  })
  await page.getByText('Waiting for device GPS', {exact: true}).waitFor()
  await page.evaluate(() => window.navTest.gps(true))
  await page.getByTitle('Route preview', {exact: true}).waitFor()
  assert.equal(await page.locator('.navigation-trip-duration').innerText(), '10 min')
  assert.match(await page.locator('.navigation-trip-meta').innerText(), /4\.2 km\s*·\s*\d{2}:\d{2}/)
  assert.equal(await map.getAttribute('data-route'), 'true')
  assert.equal(await map.getAttribute('data-navigating'), 'false', 'Parked preview fits the full route instead of driving follow mode')
  assert.equal(await page.getByText('Ready when ignition turns on').count(), 0)
  assert.equal(await page.getByText('Route preview', {exact: true}).count(), 0)
  const previews = previewRequests
  await page.waitForTimeout(1200)
  assert.equal(previewRequests, previews, 'Repeated GPS snapshots must not request duplicate previews')
  await page.screenshot({path: '/tmp/asius-parked-route-preview.png'})
  // Comma's GPS stops offroad. Retain a per-device origin across app reopen.
  await page.evaluate(() => {window.navTest.gps(false); window.navTest.reopen()})
  await page.getByTitle('Preview from last device location', {exact: true}).waitFor()
  assert.equal(await map.getAttribute('data-route'), 'true')
  assert.equal(await page.getByLabel('Device location', {exact: true}).count(), 0, 'Saved coordinates must not appear as live GPS')
  await page.evaluate(() => window.navTest.gps(true))
  await page.getByTitle('Route preview', {exact: true}).waitFor()
  // Preview errors retain the accepted destination and can be retried.
  await end.click()
  await page.evaluate(() => window.navTest.echo())
  failPreview = true
  await select()
  await end.waitFor()
  await page.evaluate(() => window.navTest.echo())
  await page.getByRole('alert').filter({hasText: 'Navigation is unavailable'}).waitFor()
  assert.equal(await end.isVisible(), true)
  await page.getByRole('button', {name: 'Retry', exact: true}).click()
  await page.getByTitle('Route preview', {exact: true}).waitFor()
  // Starting the car switches to following and authoritative device guidance.
  await page.evaluate(() => {window.navTest.ignition(true); window.navTest.guidance()})
  await page.getByLabel('Next turn').waitFor()
  assert.equal(await page.locator('.navigation-trip-duration').innerText(), '4 min')
  assert.match(await page.locator('.navigation-trip-meta').innerText(), /1\.8 km\s*·\s*\d{2}:\d{2}/)
  assert.equal(await map.getAttribute('data-navigating'), 'true')
  await page.waitForTimeout(1200)
  const mapView = () => page.evaluate(() => {const map = window.navMapTest.map; return {center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), padding: map.getPadding()}})
  const mapBefore = await mapView()
  const previewsBeforeDirections = previewRequests
  const closedHeight = (await page.locator('.navigation-device-card').boundingBox()).height
  await page.locator('.navigation-drawer-handle').click()
  await page.waitForTimeout(300)
  assert.deepEqual(await mapView(), mapBefore, 'Expanding directions must not move the map')
  assert.equal(previewRequests, previewsBeforeDirections, 'Opening directions needs no extra route request')
  await page.getByLabel('Route directions').getByText('Arrive at Airport', {exact: true}).waitFor()
  assert.equal(await search.count(), 0, 'Expanded navigation shows directions instead of search')
  assert.equal(await openSearch.count(), 0)
  assert.equal(await page.getByLabel('Route directions').locator('li').count(), 2, 'Passed maneuvers are removed')
  await page.screenshot({path: '/tmp/asius-navigation-directions-desktop.png'})
  await page.setViewportSize({width: 390, height: 844})
  await page.screenshot({path: '/tmp/asius-navigation-directions-mobile.png'})
  await page.mouse.click(200, 100)
  await page.setViewportSize({width: 1100, height: 700})
  assert.equal((await page.locator('.navigation-device-card').boundingBox()).height, closedHeight)
  // Two GPS samples must move both the arrow and remaining route throughout the interval.
  await page.evaluate(() => window.navTest.position(.05))
  await page.waitForTimeout(1000)
  await page.evaluate(() => window.navTest.position(.1))
  const samples = await page.evaluate(async () => {
    const samples = [], started = performance.now()
    while (performance.now() - started < 800) {
      await new Promise(requestAnimationFrame)
      const line = window.navMapTest.map.getSource('route-ahead').serialize().data.features[0].geometry.coordinates[0]
      const marker = window.navMapTest.marker.getLngLat()
      samples.push({line, marker})
    }
    return samples
  })
  assert(new Set(samples.map(sample => sample.line[0])).size > 8, 'The route line must animate between GPS fixes')
  assert(samples.every(({line, marker}) => Math.abs(line[0] - marker.lng) < 1e-8 && Math.abs(line[1] - marker.lat) < 1e-8), 'The line and arrow must use the same animated position')
  await page.evaluate(() => window.navTest.ignition(false))
  await page.getByTitle('Route preview', {exact: true}).waitFor()
  assert.equal(await page.getByLabel('Next turn').count(), 0, 'Retained turn instructions must hide when ignition switches off')
  // History belongs to the device and survives recreating the app component.
  await end.click()
  await page.evaluate(() => {window.navTest.echo(); window.navTest.reopen()})
  await openSearch.click()
  const recents = page.getByLabel('Recent destinations', {exact: true})
  await recents.getByRole('button', {name: /Airport.*Tallinn/}).waitFor()
  await page.screenshot({path: '/tmp/asius-search-recents-final.png'})
  await page.mouse.click(700, 160)
  await openSearch.waitFor()
  assert.equal(await search.count(), 0, 'Tapping the map collapses search')
  await openSearch.click()
  const lookups = retrieveRequests
  await recents.getByRole('button').first().click()
  await end.waitFor()
  assert.equal(retrieveRequests, lookups, 'Reusing a device destination needs no address lookup')
  await page.evaluate(() => window.navTest.echo())
  await end.click()
  await page.evaluate(() => window.navTest.echo())
  await openSearch.click()
  await recents.getByRole('button').first().waitFor()
  assert.equal(await recents.getByRole('button').count(), 1, 'Reusing a destination must not duplicate history')
  assert.deepEqual(errors, [])
  console.log('Navigation passed: delayed telemetry, cancel, rejected commands, disconnection, follow, parked previews, restored destinations, delayed GPS, saved position, retry, ignition transitions.')
} catch (error) {
  console.error(errors)
  console.error(await page.locator('.navigation-device-card').innerText().catch(() => 'No navigation card'))
  await page.screenshot({path: '/tmp/asius-navigation-failure.png'}).catch(() => {})
  throw error
} finally {
  await context.close()
  await browser.close()
}
