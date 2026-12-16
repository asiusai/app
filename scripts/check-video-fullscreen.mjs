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
      await page.getByRole('button', { name: 'Camera', exact: true }).click()
      const live = page.locator('.device-live-view')
      await live.waitFor()
      // Home's camera has no buttons. Double-tap toggles landscape fullscreen in either orientation.
      // In fullscreen, swipe up shows the next camera and swipe down the previous one, as on Home.
      const cameraName = () => page.locator('.device-live-view .live-fullscreen-overlay .home-camera-pill').innerText()
      const assertCameraSwipes = async () => {
        const first = await cameraName()
        await drag(...movement(0, -100))
        await assertFullscreen('.device-live-view', true)
        assert.notEqual(await cameraName(), first, 'Swipe up shows the next camera')
        await drag(...movement(0, 100))
        await assertFullscreen('.device-live-view', true)
        assert.equal(await cameraName(), first, 'Swipe down shows the previous camera')
      }
      const doubleTap = async () => {
        const box = await page.locator('.device-live-stage').boundingBox()
        for (let i = 0; i < 2; i++) {
          await touch('touchStart', [point(box.x + box.width / 4, box.y + box.height / 4)])
          await touch('touchEnd', [])
        }
      }
      if (portrait) {
        await doubleTap()
        await assertFullscreen('.device-live-view', true)
        // Fullscreen covers the Home stage, so it repeats the speed or status, monitoring, and border.
        assert.equal(await page.locator('.device-live-view .live-fullscreen-overlay .home-hud').count(), 1, 'Fullscreen keeps the Home driving overlay')
        assert.equal(await page.locator('.device-live-view .live-fullscreen-overlay .home-view-switch').count(), 0, 'Fullscreen hides the Map and Camera switch')
        await page.waitForTimeout(200)
        await assertCameraSwipes()
        await doubleTap()
        await assertFullscreen('.device-live-view', false)
      } else {
        const canvas = await live.locator('canvas').first().elementHandle()
        await doubleTap()
        await assertFullscreen('.device-live-view', true)
        await page.waitForTimeout(200)
        for (const [dx, dy] of [
          [0, 30],
          [100, 0],
        ]) {
          await drag(...movement(dx, dy))
          await assertFullscreen('.device-live-view', true)
        }
        await assertCameraSwipes()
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
        await page.waitForTimeout(400)
        await doubleTap()
        await assertFullscreen('.device-live-view', false)
        assert(await canvas.evaluate((element) => element.isConnected), 'Fullscreen exit preserves the live canvas')
      }
      await page.getByRole('button', { name: 'Map', exact: true }).click()
      await page.getByRole('button', { name: /^(Routes|Drives)$/ }).first().click()
      await page.locator('.route-selector-list button').first().click()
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
      console.log(`${fallback ? 'Popover' : 'Fullscreen'} / ${portrait ? 'rotated portrait' : 'landscape'}: Live camera swipes, recording swipe exit, rejected gestures, stream continuity and recording playback passed`)
      await page.close()
    }
  }
} finally {
  await browser.close()
}
