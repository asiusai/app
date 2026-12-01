import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.APP_URL || 'http://127.0.0.1:4115'
const browser = await chromium.launch()
try {
  for (const fallback of [false, true]) {
    for (const portrait of [false, true]) {
      const page = await browser.newPage({ viewport: portrait ? { width: 390, height: 844 } : { width: 844, height: 390 }, isMobile: true, hasTouch: true })
      const cdp = await page.context().newCDPSession(page)
      await page.addInitScript((fallback) => {
        Object.defineProperty(screen.orientation, 'lock', {
          value: async () => {
            throw new Error('Test landscape layout fallback')
          },
        })
        if (fallback) Object.defineProperty(document, 'fullscreenEnabled', { get: () => false })
      }, fallback)
      const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
      const point = (x, y, id = 1) => ({ x, y, id })
      const drag = async (from, to) => {
        await touch('touchStart', [from])
        for (let i = 1; i <= 5; i++) {
          await touch('touchMove', [point(from.x + ((to.x - from.x) * i) / 5, from.y + ((to.y - from.y) * i) / 5)])
        }
        await touch('touchEnd', [])
        await page.waitForTimeout(100)
      }
      // Map video-local movement through the portrait landscape fallback.
      const movement = (dx, dy) => (portrait ? [point(260, 360), point(260 - dy, 360 + dx)] : [point(360, 110), point(360 + dx, 110 + dy)])
      const assertFullscreen = async (selector, expected) => {
        await page.waitForFunction(({ selector, expected }) => document.querySelector(selector)?.dataset.fullscreen === String(expected), { selector, expected }, { timeout: 10_000 })
      }
      await page.goto(`${base}/EWWJMCUDYtbmAAWV86rpzymokKmcAyQAvdBEgUh6uLSo`)
      await page.getByRole('button', { name: 'Live view', exact: true }).click()
      const live = page.locator('.device-live-view')
      const camera = page.getByRole('button', { name: 'Camera: Road. Switch to Wide' })
      const viewBox = await live.boundingBox()
      const cameraBox = await camera.boundingBox()
      assert(cameraBox.x < viewBox.x + viewBox.width / 2, 'Camera selector is on the left')
      const canvas = await live.locator('canvas').first().elementHandle()
      await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click()
      await assertFullscreen('.device-live-view', true)
      await page.waitForTimeout(200)
      const controls = await camera.evaluate((element) => ({ left: element.offsetLeft, width: element.parentElement.clientWidth }))
      assert(controls.left < controls.width / 2, 'Camera selector remains on the landscape left')
      await page.getByRole('button', { name: 'Light settings', exact: true }).click()
      await page.getByRole('dialog', { name: 'Light settings' }).waitFor()
      await page.getByRole('button', { name: 'Close light settings' }).click()
      for (const [dx, dy] of [
        [0, 30],
        [100, 0],
        [0, -65],
      ]) {
        await drag(...movement(dx, dy))
        await assertFullscreen('.device-live-view', true)
      }
      const [start, end] = movement(0, 100)
      await touch('touchStart', [start])
      await touch('touchStart', [start, point(start.x + 30, start.y + 20, 2)])
      await touch('touchMove', [end, point(end.x + 30, end.y + 20, 2)])
      await touch('touchEnd', [])
      await assertFullscreen('.device-live-view', true)
      await touch('touchStart', [start])
      await touch('touchMove', [end])
      await touch('touchCancel', [])
      await assertFullscreen('.device-live-view', true)
      await drag(...movement(0, 100))
      await assertFullscreen('.device-live-view', false)
      assert(await canvas.evaluate((element) => element.isConnected), 'Swipe preserves the live canvas')
      if (!portrait) {
        const doubleTap = async () => {
          const box = await page.locator('.device-live-stage').boundingBox()
          for (let i = 0; i < 2; i++) {
            await touch('touchStart', [point(box.x + box.width / 4, box.y + box.height / 4)])
            await touch('touchEnd', [])
          }
        }
        await doubleTap()
        await assertFullscreen('.device-live-view', true)
        await page.waitForTimeout(200)
        await doubleTap()
        await assertFullscreen('.device-live-view', false)
      }
      await camera.click()
      await page.getByRole('button', { name: 'Camera: Wide. Switch to Driver' }).waitFor()
      await page.getByRole('button', { name: 'Close live view', exact: true }).click()
      await page.getByRole('button', { name: 'Routes', exact: true }).click()
      await page.getByRole('button', { name: /Sample drive/ }).click()
      await page.getByRole('button', { name: 'Fullscreen recording', exact: true }).click()
      await assertFullscreen('.route-player', true)
      await page.waitForTimeout(200)
      const video = page.getByLabel('Recorded drive', { exact: true })
      await video.evaluate((element) => element.play())
      const seek = await page.getByRole('slider', { name: 'Seek recording', exact: true }).boundingBox()
      const seekStart = point(seek.x + seek.width / 2, seek.y + seek.height / 2)
      await drag(seekStart, portrait ? point(seekStart.x - 80, seekStart.y) : point(seekStart.x, seekStart.y + 80))
      await assertFullscreen('.route-player', true)
      await video.evaluate((element) => element.play())
      await drag(...movement(0, 100))
      await assertFullscreen('.route-player', false)
      assert(await video.evaluate((element) => !element.paused), 'Swipe does not pause recording playback')
      console.log(`${fallback ? 'Popover' : 'Fullscreen'} / ${portrait ? 'rotated portrait' : 'landscape'}: swipe exit, rejected gestures, stream continuity, camera selector and recording playback passed`)
      await page.close()
    }
  }
} finally {
  await browser.close()
}
