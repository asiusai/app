import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://api.mapbox.com/directions/v5/mapbox/driving-traffic/**', (route) =>
    route.fulfill({
      json: {
        routes: [
          {
            distance: 2000,
            duration: 180,
            geometry: {
              coordinates: [
                [24.7536, 59.437],
                [24.746, 59.444],
                [24.7384, 59.4512],
              ],
            },
            legs: [
              {
                steps: [
                  { distance: 1000, duration: 90, maneuver: { type: 'depart', instruction: 'Continue north' }, bannerInstructions: [{ distanceAlongGeometry: 1000, primary: { text: 'Harbour road', type: 'turn', modifier: 'left' } }] },
                  { distance: 1000, duration: 90, maneuver: { type: 'turn', modifier: 'left', instruction: 'Turn left onto Harbour road' } },
                  { distance: 0, duration: 0, maneuver: { type: 'arrive', instruction: 'You have arrived' } },
                ],
              },
            ],
          },
        ],
      },
    }),
  )
  // Keep the app and its virtual device intact; expose the existing client for assertions only.
  await page.route(/\/src\/demo-client\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    assert(body.includes('return new Proxy(client,'))
    await route.fulfill({ response, body: body.replace('return new Proxy(client,', 'return window.demoClient = new Proxy(client,') })
  })
  await page.goto(`${origin}/pair/demo`)
  await page.waitForFunction(() => !!window.demoClient)
  await page.getByRole('button', { name: 'Search destinations', exact: true }).click()
  await page.getByRole('button', { name: /Seaplane Harbour/ }).click()
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.getByLabel('Next turn', { exact: true }).waitFor()
  assert.match(await page.getByLabel('Next turn', { exact: true }).innerText(), /Harbour road/)
  await page.getByRole('button', { name: 'End route', exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /Developer/ }).click()
  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('searchbox', { name: 'Search parameters' }).fill('DemoIgnition')
  await page.getByRole('button', { name: /DemoIgnition On Boolean/ }).click()
  await page.getByRole('switch', { name: 'DemoIgnition' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForFunction(async () => (await window.demoClient.callMethod(location.pathname.split('/')[1], 'getAllParams')).DemoIgnition === false)
  await page.getByRole('button', { name: 'Back to developer', exact: true }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ state: 'hidden' })
  await page.locator('.xterm-helper-textarea').pressSequentially('params put IsMetric false')
  await page.locator('.xterm-helper-textarea').press('Enter')
  await page.waitForFunction(async () => (await window.demoClient.callMethod(location.pathname.split('/')[1], 'getAllParams')).IsMetric === false)
  await page.getByRole('button', { name: 'Back to developer', exact: true }).click()
  await page.getByRole('button', { name: /Cabana/ }).click()
  await page.locator('.route-can-message').first().waitFor({ timeout: 45000 })
  assert.equal(await page.locator('video,audio').count(), 0)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Resume live', exact: true }).click()
  await page.getByRole('button', { name: 'Back to developer', exact: true }).click()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: 'Live view', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.in-car-image canvas')?.width > 100, null, { timeout: 30000 })
  await page.locator('.device-view-actions .camera-cycle-toggle').click()
  await page.getByRole('button', { name: 'Routes', exact: true }).click()
  await page.getByRole('button', { name: /Sample drive/ }).click()
  await page.getByRole('button', { name: 'Upload all segments road.mp4', exact: true }).click()
  await page.getByRole('button', { name: 'Download all segments road.mp4', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Preserve route', exact: true }).click()
  await page.getByRole('button', { name: 'Stop preserving route', exact: true }).waitFor()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete route', exact: true }).click()
  await page.getByRole('button', { name: 'Restore sample drive', exact: true }).click()
  await page.getByRole('button', { name: /Sample drive/ }).waitFor()
  await page.evaluate(() => window.demoClient.callMethod(location.pathname.split('/')[1], 'resetOnboarding'))
  await page.getByRole('heading', { name: 'Terms and services', exact: true }).waitFor()
  await page.getByRole('checkbox', { name: /I accept/ }).check()
  await page.getByRole('button', { name: 'Accept and continue', exact: true }).click()
  await page.getByRole('heading', { name: 'What is openpilot?', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('heading', { name: 'Driver monitoring', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
  await page.getByRole('button', { name: 'Live view', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Demo device: navigation, parameter editor, parked state, terminal, live CAN, cameras, upload, preservation, deletion, restore and onboarding passed.')
} finally {
  await browser.close()
}
