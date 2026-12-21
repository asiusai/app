// Run against the local app. Uses only the bundled demo recording.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
const base = process.env.APP_ORIGIN ?? 'http://127.0.0.1:4100'
const output = '/tmp/asius-route-details'
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ headless: true })
let page
try {
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark', serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let workers = 0
  page.on('worker', (worker) => {
    if (worker.url().includes('route-log-worker')) workers++
  })
  await page.goto(base + '/pair/demo')
  await page.locator('.home-stage').waitFor()
  const owner = new URL(page.url()).pathname.split('/')[1]
  await page.goto(`${base}/${owner}/00000001--0d3e0d3e0d`)
  await page.getByRole('tab', { name: 'Files', exact: true }).waitFor()
  assert.equal(await page.getByRole('tab', { name: 'Files', exact: true }).getAttribute('aria-selected'), 'true')
  const logDownload = page.getByRole('button', { name: 'Download all segments rlog.zst' })
  await logDownload.waitFor()
  const logLabel = page.locator('.route-file-row').filter({ has: logDownload }).locator('.route-file-label')
  const previewLabel = page.getByRole('button', { name: 'Preview all segments preview.mp4' })
  assert.equal(await logDownload.isEnabled(), true)
  assert.equal(await logLabel.evaluate((element) => getComputedStyle(element).color), await previewLabel.evaluate((element) => getComputedStyle(element).color))
  assert.equal(await logLabel.evaluate((element) => getComputedStyle(element).opacity), '1')
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await page.locator('.route-hud .home-speed strong').waitFor()
  // Bottom views default to None. Choosing Map shows the inset at the lower left.
  assert.equal(await page.locator('.route-inset').count(), 0)
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.getByRole('button', { name: /^Bottom left/ }).click()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  const inset = await page.getByRole('region', { name: 'Route map inset' }).boundingBox()
  const stage = await page.locator('.route-video-frame').boundingBox()
  assert.ok(inset.x < stage.x + stage.width / 2 && Math.abs(inset.width - stage.width * 0.28) < 3, 'Map inset sits at the lower left at 28% width')
  const workersBeforeGraphs = workers
  await page.locator('video').evaluate((video) => video.pause())
  await page.locator('video').click({ position: { x: 100, y: 100 } })
  await page.waitForFunction(() => !document.querySelector('video').paused)
  await page.locator('video').click({ position: { x: 100, y: 100 } })
  await page.waitForFunction(() => document.querySelector('video').paused)

  const video = page.locator('video[aria-label="Recorded drive"]')
  const videoElement = await video.elementHandle()
  const position = await video.evaluate((element) => element.currentTime)
  const routeTab = page.getByRole('tab', { name: 'Route', exact: true })
  const routePanel = page.getByRole('tabpanel', { name: 'Route', exact: true })
  assert.equal(await page.getByRole('region', { name: 'Recorded route map' }).count(), 0)
  await routeTab.click()
  await routePanel.getByRole('region', { name: 'Recorded route map' }).waitFor()
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    const viewer = await page.locator('.route-viewer-content').boundingBox()
    const frame = await video.boundingBox()
    const summary = await page.getByRole('region', { name: 'Drive information' }).boundingBox()
    const map = await routePanel.boundingBox()
    assert.ok(Math.abs(frame.width - viewer.width) < 2, 'Video should fill the viewer')
    assert.ok(summary.y >= frame.y + frame.height - 1 && summary.height < 90, 'Summary should fit below the video and its controls')
    assert.ok(map.y > summary.y && map.width > viewer.width - 4, 'Map should fill the tab panel under the summary')
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('tab', { name: 'Graphs', exact: true }).click()
  assert.equal(await page.getByRole('region', { name: 'Recorded route map' }).count(), 0)
  assert.equal(await video.evaluate((element, original) => element === original, videoElement), true)
  assert.equal(await video.evaluate((element) => element.currentTime), position)
  await page.waitForFunction(() => document.querySelector('.route-graph-frame path[stroke]')?.getAttribute('d'), {}, { timeout: 45000 })
  assert.equal(workers, workersBeforeGraphs, 'Graphs must reuse the overlay worker result')
  assert.equal(await page.locator('.route-insights-status').count(), 0)

  const graph = page.getByRole('slider', { name: 'Drive graph playhead' })
  await graph.scrollIntoViewIfNeeded()
  const bounds = await graph.boundingBox()
  const duration = await page.locator('video').evaluate((video) => video.duration)
  await page.mouse.click(bounds.x + 40 + (bounds.width - 52) * 0.7, bounds.y + 60)
  await page.waitForFunction((target) => Math.abs(document.querySelector('video').currentTime - target) < 0.2, duration * 0.7)
  await page.mouse.move(bounds.x + 40 + (bounds.width - 52) * 0.7, bounds.y + 60)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 40 + (bounds.width - 52) * 0.3, bounds.y + 60, { steps: 10 })
  await page.mouse.up()
  await page.waitForFunction((target) => Math.abs(document.querySelector('video').currentTime - target) < 0.2, duration * 0.3)
  assert.equal(await page.locator('video').evaluate((video) => video.paused), true)
  await graph.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction((target) => Math.abs(document.querySelector('video').currentTime - target) < 0.2, duration * 0.3 + 1)
  assert.match(await page.locator('.route-graph-toolbar').innerText(), /^\d+:\d{2}$/)
  assert.equal(await graph.evaluate((element) => getComputedStyle(element).outlineStyle), 'none')
  const playheadX = Number(await page.locator('.route-graph-playhead line').getAttribute('x1'))
  assert.ok(Math.abs(playheadX - (40 + ((bounds.width - 52) * (duration * 0.3 + 1)) / duration)) < 3)
  for (const label of ['Voltage', 'Temperature', 'CPU', 'GPU', 'Fan', 'CAN faults', 'Accelerator', 'Brake', 'Steering', 'Indicators', 'Gears', 'Driver focus']) {
    await page.getByRole('button', { name: label, exact: true }).click()
  }
  assert.equal(await page.locator('.route-graph-frame path[d*="NaN"], .route-graph-frame path[d*="Infinity"]').count(), 0)
  await page.getByRole('tab', { name: 'Info', exact: true }).click()
  await page.getByRole('tabpanel', { name: 'Info', exact: true }).waitFor()
  // The device's summary records the car and the software.
  assert.equal(await page.getByRole('tabpanel', { name: 'Info', exact: true }).getByRole('img', { name: 'Not recorded' }).count(), 0)
  assert.match(await page.getByRole('tabpanel', { name: 'Info', exact: true }).innerText(), /TESLA_MODEL_3[\s\S]*Asius v0/)
  assert.doesNotMatch(await page.getByRole('tabpanel', { name: 'Info', exact: true }).innerText(), /Maximum speed|Recorded measurements|Engaged time|Car and software|Acceleration control/)

  await page.getByRole('tab', { name: 'Graphs', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Voltage', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(workers, workersBeforeGraphs, 'Tab switches must reuse parsed logs')
  for (const label of ['Model action', 'Lane confidence', 'Model motion', 'Road edges', 'Model lead', 'Disengagement prediction', 'Lane change prediction', 'Model performance']) {
    const option = page.getByRole('button', { name: label, exact: true })
    assert.equal(await option.isEnabled(), true)
    await option.click()
  }
  assert.equal(await page.locator('.route-graph-frame path[d*="NaN"], .route-graph-frame path[d*="Infinity"]').count(), 0)
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.getByRole('button', { name: 'Driving overlays' }).click()
  await page.getByRole('button', { name: 'qlog', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Model motion', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: 'Driving overlays' }).click()
  await page.getByRole('button', { name: 'rlog', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Model motion', exact: true }).getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  for (const label of ['Model action', 'Lane confidence', 'Model motion', 'Road edges', 'Model lead', 'Disengagement prediction', 'Lane change prediction', 'Model performance'])
    await page.getByRole('button', { name: label, exact: true }).click()

  // Return to a compact selection for screenshots.
  for (const label of ['Temperature', 'CPU', 'GPU', 'Fan', 'CAN faults', 'Accelerator', 'Brake', 'Steering', 'Indicators', 'Gears', 'Driver focus']) await page.getByRole('button', { name: label, exact: true }).click()
  await page.locator('.route-details').scrollIntoViewIfNeeded()
  await page.locator('.route-details').screenshot({ path: `${output}/desktop.png` })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await page.locator('.route-details').scrollIntoViewIfNeeded()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.locator('.route-details').screenshot({ path: `${output}/mobile-${width}.png` })
  }
  await page.getByRole('tab', { name: 'Files', exact: true }).click()
  assert.equal(await page.getByRole('region', { name: 'Route files', exact: true }).count(), 1)
  await page.getByRole('tab', { name: 'Info', exact: true }).click()
  await page.reload()
  await page.getByRole('tab', { name: 'Files', exact: true }).waitFor()
  assert.equal(await page.getByRole('tab', { name: 'Files', exact: true }).getAttribute('aria-selected'), 'true')
  await page.getByRole('tab', { name: 'Graphs', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Voltage', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('button', { name: 'Temperature', exact: true }).getAttribute('aria-pressed'), 'false')
  await page.goto(`${base}/${owner}/00000001--0d3e0d3e0d/3/9`)
  await page.getByRole('tab', { name: 'Graphs', exact: true }).click()
  await page.getByRole('slider', { name: 'Drive graph playhead' }).waitFor()
  await page.waitForFunction(() => document.querySelector('.route-graph-frame svg')?.getAttribute('aria-valuemax') === '9')
  const trimmed = page.getByRole('slider', { name: 'Drive graph playhead' })
  assert.equal(await trimmed.getAttribute('aria-valuemin'), '3')
  assert.equal(await page.getByRole('button', { name: 'Voltage', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('group', { name: 'Graph time range' }).count(), 0)
  assert.equal(await page.locator('.route-graph-help').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Cabana', exact: true }).innerText(), '')
  assert.deepEqual(errors, [])
  console.log('PASS: shared parsing, graph/video seeking, video clicks, saved tab and graph settings, clip range, model signals, Info, and mobile layout.')
} catch (error) {
  if (page) {
    console.error(await page.evaluate(() => ({ url: location.href, videoTime: document.querySelector('video')?.currentTime, graph: document.querySelector('.route-graph-frame svg')?.outerHTML.slice(0, 400), scrollY })))
    await page.screenshot({ path: `${output}/failure.png` })
  }
  throw error
} finally {
  await browser.close()
}
