// Run against the local app. Uses only the bundled demo recording.
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const browser = await chromium.launch({ headless: true })
const base = (process.env.APP_ORIGIN ?? 'http://localhost:4100').replace(/\/$/, '')
const screenshots = process.env.CABANA_SCREENSHOTS ?? '/tmp/asius-cabana-ui'
await mkdir(screenshots, { recursive: true })
const route = '/1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC/00000001--0d3e0d3e0d'
try {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1050 }, colorScheme: 'dark', serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const blobErrors = []
  page.on('requestfailed', (request) => {
    if (request.url().startsWith('blob:') && request.failure()?.errorText !== 'net::ERR_ABORTED') blobErrors.push(request.failure()?.errorText)
  })
  await page.goto(base + '/pair/demo')
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  let downloads = 0
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/files/0/rlog.zst')) downloads++
  })
  await page.goto(base + route)
  await page.getByRole('region', { name: 'Drive information' }).waitFor()
  assert.equal(await page.getByRole('navigation', { name: 'Recording view' }).count(), 0)
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  assert.equal(new URL(page.url()).pathname, route)
  await page.locator('.route-can-message').first().waitFor({ timeout: 60000 })
  await page.locator('.route-viewer-heading .route-dbc-name').filter({ hasText: 'tesla_model3_party.dbc' }).waitFor()
  assert.equal(await page.locator('.route-can-raw').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Cabana', exact: true }).getAttribute('aria-pressed'), 'true')
  await page.locator('video').evaluate((v) => v.pause())
  assert.equal(downloads, 1, 'CAN and video must share one full-log download')
  assert.equal(await page.getByRole('region', { name: 'Drive information' }).count(), 0)
  assert.equal(await page.getByRole('region', { name: 'Route', exact: true }).count(), 0)
  assert.equal(await page.locator('.route-files').count(), 0)
  await page.getByRole('textbox', { name: 'Filter Bus', exact: true }).fill('0')
  await page.getByRole('textbox', { name: 'Filter ID' }).fill('0x108')
  assert.equal(await page.locator('.route-can-message').count(), 1)
  await page.locator('.route-can-message').click()
  await page.locator('.route-can-details header').filter({ hasText: '0x108' }).waitFor()
  await page.getByRole('textbox', { name: 'Filter ID' }).fill('')
  await page.getByRole('combobox', { name: 'Message view' }).selectOption('logs')
  const history = page.locator('.route-can-history-scroll button').nth(5)
  const target = await history.locator('time').innerText()
  const parts = target.split(':')
  const seconds = Number(parts[0]) * 60 + Number(parts[1])
  await history.click()
  await page.waitForTimeout(300)
  assert.ok(Math.abs((await page.locator('video').evaluate((v) => v.currentTime)) - seconds) < 0.15)
  await page.locator('.device-route-preview').evaluate((el) => {
    el.scrollTop = 0
  })
  const panels = await page.locator('.route-can-list').boundingBox(),
    video = await page.locator('.route-player').boundingBox()
  const details = await page.locator('.route-can-details').boundingBox()
  assert.ok(Math.abs(panels.y + panels.height - details.y - details.height) < 2, 'Details and message list must fill the same screen height')
  assert.ok(await page.locator('.device-route-preview').evaluate((el) => el.scrollHeight <= el.clientHeight), 'Cabana page must not scroll')
  assert.ok(panels.width >= 460, 'Desktop CAN panel must fit every column')
  assert.ok(await page.locator('.route-can-message-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth), 'CAN messages must not scroll horizontally')
  assert.ok(
    (await page.locator('.route-can-message td:nth-child(4)').allTextContents()).every((text) => /^(\d+|-)$/.test(text)),
    'Frequency must use whole numbers',
  )
  assert.ok(panels.x < video.x)
  assert.ok(Math.abs(details.x - video.x) < 1)
  assert.ok(details.y >= video.y + video.height)
  assert.ok(Math.abs(panels.y - video.y) < 1)
  assert.equal(await page.getByRole('combobox', { name: 'CAN log segment' }).count(), 0)
  await page.getByRole('combobox', { name: 'Message view' }).selectOption('messages')
  await page.locator('.route-can-signal-name').filter({ hasText: 'DI_axleSpeed' }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: 'Search CAN messages' }).count(), 0)
  assert.equal(await page.getByRole('combobox', { name: 'CAN bus' }).count(), 0)
  assert.equal(await page.locator('.route-can-list footer').count(), 0)
  await page.getByRole('textbox', { name: 'Filter Name', exact: true }).fill('DI_axleSpeed')
  assert.equal(await page.locator('.route-can-message').count(), 1)
  await page.getByRole('textbox', { name: 'Filter Name', exact: true }).fill('')
  await page.getByRole('textbox', { name: 'Filter Signal', exact: true }).fill('axleSpeed')
  assert.equal(await page.locator('.route-can-signal').count(), 1)
  await page.getByRole('textbox', { name: 'Filter Signal', exact: true }).fill('')
  assert.equal(await page.getByRole('textbox', { name: 'Filter Node', exact: true }).count(), 0)
  assert.equal(await page.getByText('Loading CAN messages…', { exact: true }).count(), 0)
  await page.getByRole('textbox', { name: 'Filter Bytes', exact: true }).fill('NOT_BYTES')
  assert.equal(await page.locator('.route-can-message').count(), 0)
  await page.getByRole('textbox', { name: 'Filter Bytes', exact: true }).fill('')
  assert.ok((await page.locator('.route-can-live-bytes > span').count()) > 0)
  const beforeBytes = await page.locator('.route-can-live-bytes').allTextContents()
  await page.locator('video').evaluate((v) => {
    v.currentTime = 5
  })
  await page.waitForFunction((before) => JSON.stringify([...document.querySelectorAll('.route-can-live-bytes')].map((el) => el.textContent)) !== JSON.stringify(before), beforeBytes)
  assert.ok((await page.locator('.route-can-live-bytes > .active').count()) > 0)
  await page.getByRole('textbox', { name: 'Filter Freq', exact: true }).fill('999999')
  assert.equal(await page.locator('.route-can-message').count(), 0)
  await page.getByRole('textbox', { name: 'Filter Freq', exact: true }).fill('')
  assert.ok((await page.locator('.route-can-bit.defined').count()) > 0)
  const swatch = await page
    .locator('.route-can-swatch')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.notEqual(swatch, 'rgba(0, 0, 0, 0)')
  assert.equal(await page.evaluate(() => localStorage.getItem('asius.route.cabana.1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC.00000001--0d3e0d3e0d')), 'true')
  assert.equal(await page.evaluate(() => localStorage.getItem('asius.route.cabana.1fYRRC6B9Cy4QvyNqAFbUhKsPXPWZrJEf7w1CeQVTzjC.other-route')), null)
  await page.screenshot({ path: join(screenshots, 'desktop.png') })
  await page.locator('.device-app').evaluate((el) => {
    el.classList.replace('theme-dark', 'theme-light')
  })
  assert.equal(await page.locator('.route-can-list').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)')
  await page.screenshot({ path: join(screenshots, 'desktop-light.png') })
  await page.locator('.device-app').evaluate((el) => {
    el.classList.replace('theme-light', 'theme-dark')
  })
  await page.getByRole('button', { name: 'Fullscreen recording' }).click()
  await page.waitForFunction(() => !!document.fullscreenElement)
  await page.waitForTimeout(300)
  const fullscreen = await page.locator('.route-video-frame').boundingBox()
  const viewport = page.viewportSize()
  assert.ok(Math.abs(fullscreen.width - viewport.width) < 2 || Math.abs(fullscreen.height - viewport.height) < 2, 'Fullscreen must fill at least one screen dimension')
  assert.ok(fullscreen.width <= viewport.width + 1 && fullscreen.height <= viewport.height + 1)
  await page.screenshot({ path: join(screenshots, 'fullscreen.png') })
  await page.evaluate(() => document.exitFullscreen())
  for (const width of [820, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.waitForTimeout(250)
    if (width === 390) {
      await page.getByRole('button', { name: 'Back to CAN messages' }).click()
      await page.getByRole('textbox', { name: 'Filter ID' }).fill('0x257')
      await page.locator('.route-can-message').first().click()
      await page.locator('.device-route-preview').evaluate((el) => {
        el.scrollTop = 0
      })
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    assert.ok(await page.locator('.device-route-preview').evaluate((el) => el.scrollHeight <= el.clientHeight), 'Cabana page must not scroll on narrow screens')
    assert.ok(await page.locator('.route-can-message-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth), 'CAN messages must fit on narrow screens')
    await page.screenshot({ path: join(screenshots, `${width}.png`), fullPage: true })
  }
  for (const viewport of [
    { width: 844, height: 390 },
    { width: 1440, height: 390 },
  ]) {
    await page.setViewportSize(viewport)
    await page.waitForTimeout(100)
    assert.ok(await page.locator('.device-route-preview').evaluate((el) => el.scrollHeight <= el.clientHeight), 'Short Cabana windows must not scroll')
    assert.ok(await page.locator('.route-can-detail-body').evaluate((el) => el.clientHeight > 0), 'Message details must remain usable in landscape')
  }
  await page.setViewportSize({ width: 390, height: 1000 })
  assert.equal(await page.getByRole('navigation', { name: 'Recording view' }).count(), 0)
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  assert.equal(new URL(page.url()).pathname, route)
  await page.getByRole('region', { name: 'Drive information' }).waitFor()
  assert.equal(await page.locator('.route-can-panels').count(), 0)
  await page.getByRole('button', { name: 'Cabana', exact: true }).click()
  await page.locator('.route-can-message').first().waitFor({ timeout: 2000 })
  assert.equal(downloads, 1, 'Reopening Cabana must reuse cached logs')
  assert.equal(new URL(page.url()).pathname, route)
  await page.reload()
  await page.locator('.route-can-message').first().waitFor({ timeout: 60000 })
  assert.equal(await page.getByRole('button', { name: 'Cabana', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(new URL(page.url()).pathname, route)
  await page.goto(base + route + '/5/15')
  await page.locator('.route-can-message').first().waitFor({ timeout: 60000 })
  await page.locator('video').evaluate((v) => v.pause())
  assert.ok(await page.locator('video').evaluate((v) => v.currentTime >= 5))
  assert.equal(new URL(page.url()).pathname, route + '/5/15')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  const loop = page.getByRole('switch', { name: 'Loop', exact: true })
  assert.equal(await loop.getAttribute('aria-checked'), 'false')
  await loop.click()
  assert.equal(await loop.getAttribute('aria-checked'), 'true')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.locator('video').evaluate(async (v) => {
    v.currentTime = 14.9
    await v.play()
  })
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return v.currentTime >= 5 && v.currentTime < 7 && !v.paused
  })
  await page.locator('video').evaluate((v) => v.pause())
  await page.reload()
  await page.locator('.route-can-message').first().waitFor({ timeout: 60000 })
  await page.locator('video').evaluate((v) => v.pause())
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  assert.equal(await loop.getAttribute('aria-checked'), 'true')
  await loop.click()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.locator('video').evaluate(async (v) => {
    v.currentTime = 14.9
    await v.play()
  })
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return v.currentTime >= 15 && v.paused
  })
  const timeline = await page.locator('.route-timeline').boundingBox()
  assert.equal(timeline.height, 4)
  await page.goto(base + route)
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await page.locator('video').evaluate((v) => v.pause())
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await loop.click()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.locator('video').evaluate(async (v) => {
    v.currentTime = v.duration - 0.1
    await v.play()
  })
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return v.currentTime < 2 && !v.paused
  })
  await page.locator('video').evaluate((v) => v.pause())
  for (const name of ['Cabin', 'Wide', 'Preview']) {
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
    await page.getByRole('button', { name: /^Main/ }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  }
  assert.deepEqual(blobErrors, [])
  assert.deepEqual(errors, [])
  console.log(
    'PASS: unchanged URLs, persisted route mode, cached logs, automatic DBC, CAN decode, column filters, live bytes, integer frequency, no horizontal scrolling, signal colors, fullscreen sizing, seek sync, clip loop and persistence, timeline height, desktop/tablet/mobile, clean browser console',
  )
  await page.close()
} finally {
  await browser.close()
}
