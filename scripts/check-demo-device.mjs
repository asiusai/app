import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const hostedSamples = new Set()
  if (process.env.HOSTED_DEMO === '1') {
    await page.route('https://app.asius.ai/demo-*', (route) => (route.request().method() === 'HEAD' ? route.abort('internetdisconnected') : route.continue()))
    // Exercise native media URLs without replacing the browser's session core.
    await page.route(/\/src\/demo-asset\.ts(?:\?.*)?$/, async (route) => {
      const response = await route.fetch()
      const body = await response.text()
      assert(body.includes('Capacitor.isNativePlatform()'))
      await route.fulfill({ response, body: body.replace('Capacitor.isNativePlatform()', 'true') })
    })
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/demo-') && /\.(mp4|zst)$/.test(url.pathname)) {
        assert.equal(url.origin, 'https://app.asius.ai')
        hostedSamples.add(url.pathname)
      }
    })
  }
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
  await page.getByRole('textbox', { name: 'Search destinations' }).click()
  await page.getByRole('button', { name: /Seaplane Harbour/ }).click()
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await page.getByLabel('Next turn', { exact: true }).waitFor()
  assert.match(await page.getByLabel('Next turn', { exact: true }).innerText(), /Harbour road/)
  await page.getByRole('button', { name: 'End route', exact: true }).click()
  await page.getByRole('navigation', { name: 'Device shortcuts' }).getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Network', exact: true }).click()
  const current = page.getByRole('region', { name: 'Current connection' })
  await page.getByRole('button', { name: 'Connect to Garage', exact: true }).click()
  await page.getByLabel('Wi-Fi password', { exact: true }).fill('sample-password')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await current.getByRole('heading', { name: 'Garage' }).waitFor()
  await page.getByRole('button', { name: 'Connect to Asius Demo Wi-Fi' }).click()
  await current.getByRole('heading', { name: 'Asius Demo Wi-Fi' }).waitFor()
  await page.getByRole('button', { name: 'Connect to Garage', exact: true }).click()
  await current.getByRole('heading', { name: 'Garage' }).waitFor()
  assert.equal(await page.getByLabel('Wi-Fi password', { exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  await page.getByRole('button', { name: /Parameters/ }).click()
  const search = page.getByRole('searchbox', { name: 'Search parameters' })
  await search.fill('DemoLargeText')
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="DemoLargeText"]')?.value.length > 8192)
  await search.fill('DemoText')
  const demoText = page.getByRole('textbox', { name: 'DemoText', exact: true })
  assert.equal(await demoText.inputValue(), 'Asius demo')
  await demoText.fill('Edited inline')
  await demoText.press('Enter')
  await page.waitForFunction(() => {
    const field = document.querySelector('input[aria-label="DemoText"]')
    return field && !field.readOnly && field.value === 'Edited inline'
  })
  await page.getByRole('button', { name: 'Refresh parameters' }).click()
  await page.waitForFunction(() => !document.querySelector('[aria-label="Refresh parameters"]').disabled)
  assert.equal(await demoText.inputValue(), 'Edited inline')
  await search.fill('DongleId')
  assert.equal(await page.getByRole('textbox', { name: 'DongleId', exact: true }).getAttribute('readonly'), '')
  // VamOS settings are not program params: the parameter editor does not list them.
  await search.fill('SshEnabled')
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole('textbox', { name: 'SshEnabled', exact: true }).count(), 0)
  await search.fill('DemoDriving')
  await page.getByRole('group', { name: 'DemoDriving', exact: true }).getByRole('button', { name: 'Off', exact: true }).click()
  await page.waitForFunction(async () => (await window.demoClient.callMethod(location.pathname.split('/')[1], 'getParams', { names: ['DemoDriving'] })).DemoDriving === false)
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  await page.getByRole('button', { name: 'Developer settings', exact: true }).click()
  const github = page.getByLabel('GitHub SSH keys', { exact: true })
  await github.fill('sample-user')
  await github.blur()
  const readGithub = () => page.evaluate(async () => (await window.demoClient.callMethod(location.pathname.split('/')[1], 'getSettings', { names: ['GithubUsername'] })).GithubUsername)
  assert.equal(await readGithub(), null)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('1 key installed', { exact: true }).waitFor()
  assert.equal(await readGithub(), 'sample-user')
  await github.fill('')
  await github.blur()
  assert.equal(await readGithub(), 'sample-user')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByText('1 key installed', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await readGithub(), null)
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ state: 'hidden' })
  await page.locator('.xterm-helper-textarea').pressSequentially('params put IsMetric false')
  await page.locator('.xterm-helper-textarea').press('Enter')
  await page.waitForFunction(async () => (await window.demoClient.callMethod(location.pathname.split('/')[1], 'getParams', { names: ['IsMetric'] })).IsMetric === false)
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  await page.getByRole('button', { name: /Cabana/ }).click()
  await page.locator('.route-can-message').first().waitFor({ timeout: 45000 })
  assert.equal(await page.locator('video,audio').count(), 0)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Resume live', exact: true }).click()
  await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click()
  await page.getByRole('button', { name: 'Camera', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.in-car-image canvas')?.width > 100, null, { timeout: 30000 })
  await page.getByRole('button', { name: /^(Routes|Drives)$/ }).first().click()
  if (process.env.HOSTED_DEMO === '1') {
    await page.getByRole('alert').filter({ hasText: 'Check your internet connection' }).waitFor()
    await page.unroute('https://app.asius.ai/demo-*')
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
  }
  await page.getByRole('button', { name: /Sample drive/ }).click()
  await page.getByRole('button', { name: 'Upload all segments road.mp4', exact: true }).click()
  await page.getByRole('button', { name: 'Download all segments road.mp4', exact: true }).waitFor()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download all segments road.mp4', exact: true }).click()
  assert.equal(await (await downloaded).failure(), null)
  if (process.env.HOSTED_DEMO === '1') {
    const exported = await page.evaluate(async () => {
      const { renderRoute } = await import('/src/route-render.tsx')
      const blob = await renderRoute({ demo: true, camera: { name: 'qcamera.mp4', kind: 'road', files: [] }, start: 0, end: 0.25, rate: 1, overlays: false }, AbortSignal.timeout(60000), () => {})
      return { size: blob.size, type: blob.type }
    })
    assert(exported.size > 0)
    assert.equal(exported.type, 'video/mp4')
  }
  await page.getByRole('button', { name: 'Preserve route', exact: true }).click()
  await page.getByRole('button', { name: 'Stop preserving route', exact: true }).waitFor()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Delete route', exact: true }).click()
  await page.getByRole('button', { name: 'Restore sample drive', exact: true }).click()
  await page.getByRole('button', { name: /Sample drive/ }).waitFor()
  await page.evaluate(() => window.demoClient.callMethod(location.pathname.split('/')[1], 'resetOnboarding'))
  // The program provides the terms and training pages with getOnboarding.
  await page.getByRole('heading', { name: 'openpilot terms', exact: true }).waitFor()
  await page.getByRole('checkbox', { name: /I accept/ }).check()
  await page.getByRole('button', { name: 'Accept and continue', exact: true }).click()
  for (const title of ['Welcome to openpilot', 'Engaging openpilot', 'Adaptive cruise control', 'Changing lanes']) {
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    await page.getByRole('button', { name: 'Next', exact: true }).click()
  }
  await page.getByRole('heading', { name: 'Driver monitoring check', exact: true }).waitFor()
  await page.getByText('Face detected', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('heading', { name: 'Cabin camera data', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
  await page.getByRole('button', { name: 'Camera', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  if (process.env.HOSTED_DEMO === '1') assert.equal(hostedSamples.size, 4)
  console.log('Demo device: navigation, parameter editor, parked state, terminal, live CAN, cameras, upload, preservation, deletion, restore and onboarding passed.')
} finally {
  await browser.close()
}
