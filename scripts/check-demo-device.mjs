// Walks through the app against the demo device, as a user does: live view, navigation, drives,
// settings, software update, uninstall and install, onboarding, route deletion, factory reset,
// and the first-run setup after it. Needs the dev server (TEST_URL, default http://localhost:4100).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const DEVICE = '1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC'
const browser = await chromium.launch({ headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'] })
const passed = []
const step = async (name, run) => {
  const started = Date.now()
  await run()
  passed.push(name)
  console.log(`ok ${passed.length} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
}
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Map tiles and town names need a Mapbox token that allows this origin. They are not part of the device.
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().startsWith('https://api.mapbox.com/')) errors.push(`${response.status()} ${response.url()}`)
  })
  page.on('dialog', (dialog) => void dialog.accept())
  // Directions near the demo drive in Tartu, so navigation needs no token.
  await page.route('https://api.mapbox.com/directions/v5/mapbox/driving-traffic/**', (route) =>
    route.fulfill({
      json: {
        routes: [
          {
            distance: 2000,
            duration: 180,
            geometry: {
              coordinates: [
                [26.7405, 58.3641],
                [26.73, 58.372],
                [26.7224, 58.3804],
              ],
            },
            legs: [
              {
                steps: [
                  { distance: 1000, duration: 90, maneuver: { type: 'depart', instruction: 'Continue north' }, bannerInstructions: [{ distanceAlongGeometry: 1000, primary: { text: 'Riia street', type: 'turn', modifier: 'left' } }] },
                  { distance: 1000, duration: 90, maneuver: { type: 'turn', modifier: 'left', instruction: 'Turn left onto Riia street' } },
                  { distance: 0, duration: 0, maneuver: { type: 'arrive', instruction: 'You have arrived' } },
                ],
              },
            ],
          },
        ],
      },
    }),
  )
  // Expose the client for state checks only. The app and its demo device stay unchanged.
  await page.route(/\/src\/demo\/client\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    assert(body.includes('return new Proxy(client,'))
    await route.fulfill({ response, body: body.replace('return new Proxy(client,', 'return window.demoClient = new Proxy(client,') })
  })
  const call = (method, params) => page.evaluate(([device, method, params]) => window.demoClient.callMethod(device, method, params), [DEVICE, method, params])
  const settings = async (name) => {
    await page.getByRole('navigation', { name: 'Device shortcuts' }).getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name, exact: true }).click()
  }
  const back = () => page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  const onboarding = async () => {
    await page.getByRole('heading', { name: 'openpilot terms', exact: true }).waitFor()
    await page.getByRole('checkbox', { name: /I accept/ }).check()
    await page.getByRole('button', { name: 'Accept and continue', exact: true }).click()
    for (const title of ['Welcome to openpilot', 'Engaging openpilot', 'Adaptive cruise control', 'Changing lanes', 'Device lights']) {
      await page.getByRole('heading', { name: title, exact: true }).waitFor()
      await page.getByRole('button', { name: 'Next', exact: true }).click()
    }
    await page.getByRole('heading', { name: 'Driver monitoring check', exact: true }).waitFor()
    await page.getByText('Face detected', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.getByRole('heading', { name: 'Cabin camera data', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.getByRole('button', { name: 'Camera', exact: true }).waitFor()
  }

  await step('the demo link opens the demo device', async () => {
    await page.goto(`${origin}/pair/demo`)
    await page.waitForURL(`${origin}/${DEVICE}`)
    await page.waitForFunction(() => !!window.demoClient)
    await page.getByRole('button', { name: 'Tesla Model 3' }).first().waitFor()
  })

  await step('the device is where the demo drive is', async () => {
    const { gpsLocation } = await call('getMessage', { service: 'gpsLocation' })
    assert(Math.abs(gpsLocation.latitude - 58.366) < 0.01 && Math.abs(gpsLocation.longitude - 26.741) < 0.01, JSON.stringify(gpsLocation))
  })

  await step('live view shows the cameras', async () => {
    await page.getByRole('button', { name: 'Camera', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.in-car-image canvas')?.width > 100, null, { timeout: 30000 })
    await page.getByRole('button', { name: 'Map', exact: true }).click()
  })

  await step('navigation guides to a destination and ends', async () => {
    await page.getByRole('button', { name: /Tartu Town Hall Square/ }).first().click()
    await page.getByRole('button', { name: 'Go', exact: true }).click()
    await page.getByLabel('Next turn', { exact: true }).waitFor()
    assert.match(await page.getByLabel('Next turn', { exact: true }).innerText(), /Riia street/)
    assert.equal((await call('getParams', { names: ['NavDestination'] })).NavDestination?.name, 'Tartu Town Hall Square')
    await page.getByRole('button', { name: 'End route', exact: true }).click()
    await page.waitForFunction(async (device) => (await window.demoClient.callMethod(device, 'getParams', { names: ['NavDestination'] })).NavDestination === null, DEVICE)
  })

  await step('a drive plays, uploads, downloads and is preserved', async () => {
    await page.getByRole('button', { name: /^(Routes|Drives)$/ }).first().click()
    await page.locator('.route-selector-list button').first().click()
    await page.waitForFunction(() => [...document.querySelectorAll('video')].some((video) => video.currentTime > 1), null, { timeout: 30000 })
    await page.getByRole('button', { name: 'Upload all segments road.mp4', exact: true }).click()
    // The page reads the storage inventory again every 10 s while an upload runs.
    await page.getByRole('button', { name: 'Download all segments road.mp4', exact: true }).waitFor({ timeout: 30000 })
    const downloaded = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download all segments road.mp4', exact: true }).click()
    assert.equal(await (await downloaded).failure(), null)
    await page.getByRole('button', { name: 'Preserve route', exact: true }).click()
    await page.getByRole('button', { name: 'Stop preserving route', exact: true }).click()
    await page.getByRole('button', { name: 'Preserve route', exact: true }).waitFor()
  })

  await step('controls change device settings', async () => {
    await settings('Controls')
    await page.getByRole('switch', { name: 'Metric units' }).click()
    await page.waitForFunction(async (device) => (await window.demoClient.callMethod(device, 'getParams', { names: ['IsMetric'] })).IsMetric === false, DEVICE)
    await page.getByRole('switch', { name: 'Metric units' }).click()
    await page.getByRole('textbox', { name: 'Device name' }).fill('Demo car')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'Demo car' }).first().waitFor()
    await back()
  })

  await step('Wi-Fi networks connect and switch', async () => {
    await page.getByRole('button', { name: 'Network', exact: true }).click()
    const current = page.getByRole('region', { name: 'Wi-Fi' })
    await page.getByRole('button', { name: 'Connect to Garage', exact: true }).click()
    await page.getByLabel('Wi-Fi password', { exact: true }).fill('sample-password')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await current.getByRole('heading', { name: 'Garage' }).waitFor()
    await page.getByRole('button', { name: 'Connect to Asius' }).click()
    await current.getByRole('heading', { name: 'Asius' }).waitFor()
    await back()
  })

  await step('the parameter editor parks the car', async () => {
    await page.getByRole('button', { name: /Parameters/ }).click()
    const search = page.getByRole('searchbox', { name: 'Search parameters' })
    await search.fill('DemoDriving')
    await page.getByRole('group', { name: 'DemoDriving', exact: true }).getByRole('button', { name: 'Off', exact: true }).click()
    await page.waitForFunction(async (device) => (await window.demoClient.callMethod(device, 'getParams', { names: ['IsOnroad'] })).IsOnroad === false, DEVICE)
    await back()
  })

  await step('GitHub SSH keys, terminal and live CAN work', async () => {
    await page.getByRole('button', { name: 'Developer settings', exact: true }).click()
    const github = page.getByLabel('GitHub SSH keys', { exact: true })
    await github.fill('sample-user')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('1 key installed', { exact: true }).waitFor()
    await github.fill('')
    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    await page.getByText('1 key installed', { exact: true }).waitFor({ state: 'hidden' })
    await back()
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.getByRole('button', { name: /^(Connect|Connecting…)$/ }).waitFor({ state: 'hidden' })
    await page.locator('.xterm-helper-textarea').pressSequentially('params put IsMetric false')
    await page.locator('.xterm-helper-textarea').press('Enter')
    await page.waitForFunction(async (device) => (await window.demoClient.callMethod(device, 'getParams', { names: ['IsMetric'] })).IsMetric === false, DEVICE)
    await back()
    await page.getByRole('button', { name: /Cabana/ }).click()
    await page.locator('.route-can-message').first().waitFor({ timeout: 45000 })
    await back()
  })

  await step('a software update downloads and installs', async () => {
    await page.getByRole('button', { name: 'Software', exact: true }).click()
    await page.getByRole('button', { name: 'Check', exact: true }).click()
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    await page.getByRole('button', { name: 'Install & restart', exact: true }).first().click({ timeout: 30000 })
    await page.getByText(/1\.0\.1 \(Dec 16\)/).waitFor({ timeout: 30000 })
  })

  await step('openpilot uninstalls and installs again', async () => {
    await page.getByRole('button', { name: 'Uninstall', exact: true }).click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Install openpilot', exact: true }).click()
    await page.getByRole('button', { name: 'Camera', exact: true }).waitFor({ timeout: 30000 })
    assert.equal((await call('getCapabilities')).stack.version, '1.0.0')
  })

  await step('onboarding takes the terms and training', async () => {
    await call('setOnboarding', { onboarding: null })
    await onboarding()
  })

  await step('a drive is deleted from storage', async () => {
    await page.getByRole('button', { name: /^(Routes|Drives)$/ }).first().click()
    await page.locator('.route-selector-list button').first().click()
    await page.getByRole('button', { name: 'Delete route', exact: true }).click()
    await page.getByText('This route was deleted.', { exact: true }).waitFor()
  })

  await step('a factory reset erases the device, and setup starts again', async () => {
    await settings('Software')
    await page.getByRole('button', { name: 'Factory reset', exact: true }).click()
    await page.getByRole('button', { name: 'Try a demo' }).click()
    await page.waitForURL(`${origin}/${DEVICE}`)
    // A reset device has no Wi-Fi, software, or accepted terms.
    await page.getByRole('button', { name: 'Connect to Asius', exact: true }).click()
    await page.getByLabel('Wi-Fi password', { exact: true }).fill('sample-password')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Install openpilot', exact: true }).click()
    await onboarding()
    assert.equal((await call('getSettings', { names: ['DeviceName'] })).DeviceName, 'Asius v0')
  })

  assert.deepEqual(errors, [])
  console.log(`Demo device: ${passed.length} flows passed.`)
} finally {
  await browser.close()
}
