import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true })
try {
  for (const frameApi of ['processor', 'capture', 'decoder']) {
    const carBrowser = frameApi !== 'decoder'
    const context = await browser.newContext({
      viewport: { width: 1100, height: 790 },
      serviceWorkers: 'block',
      ...(carBrowser ? { hasTouch: true, userAgent: 'Mozilla/5.0 Chrome/123.0.0.0 Tesla/2026.26' } : {}),
    })
    const page = await context.newPage()
    await context.route('**/v1/nav/maps/**', (route) => route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#336699' } }] } }))
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript((frameApi) => {
      if (frameApi !== 'processor') window.MediaStreamTrackProcessor = undefined
      if (frameApi === 'decoder') window.ImageCapture = undefined
      window.testPeers = []
      window.testPlayers = []
      window.testAudioContexts = 0
      window.testCameraFrames = 0
      const Peer = window.RTCPeerConnection
      window.RTCPeerConnection = new Proxy(Peer, {
        construct(Target, args) {
          const peer = Reflect.construct(Target, args)
          window.testPeers.push(peer)
          return peer
        },
      })
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () {
        window.testPlayers.push(this)
        return play.call(this)
      }
      const Audio = window.AudioContext
      window.AudioContext = new Proxy(Audio, {
        construct(Target, args) {
          window.testAudioContexts++
          return Reflect.construct(Target, args)
        },
      })
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        if (this.canvas.closest('.in-car-image')) window.testCameraFrames++
        return draw.apply(this, args)
      }
    }, frameApi)
    await page.goto(`${origin}/pair/demo`)
    await page.getByRole('button', { name: 'Live view', exact: true }).waitFor()
    // Let the demo pairing transition finish before interacting with Home.
    await page.waitForTimeout(1000)
    await page.locator('.home-driver-monitoring').waitFor()
    await page.getByRole('button', { name: 'Live view', exact: true }).click()
    await page.waitForFunction(() => window.testCameraFrames >= 15, null, { timeout: 30000 })
    assert.equal(await page.locator('.device-live-view video, .device-live-view audio').count(), 0)
    assert.equal(await page.locator('.device-live-view .in-car-image canvas').count(), 1)
    await page.locator('.device-view-actions .camera-cycle-toggle').waitFor()
    await page.locator('.home-driver-monitoring').waitFor()
    assert(await page.getByRole('button', { name: 'Search destinations', exact: true }).isVisible())
    assert(await page.getByLabel('Device status', { exact: true }).isVisible())
    assert(await page.locator('.navigation-map-canvas').isVisible())
    assert.equal(await page.evaluate(() => window.testAudioContexts), 0)
    assert(await page.evaluate(() => window.testPeers.every((peer) => !/m=audio/.test(peer.localDescription?.sdp || ''))))
    assert.equal(await page.getByRole('button', { name: /Disconnect video/i }).count(), 0)
    // Fullscreen must retain the same decoder, canvas, camera controls, and connection.
    const streamsBeforeFullscreen = await page.evaluate(() => window.testPeers.length)
    const canvasBeforeFullscreen = await page.locator('.in-car-image canvas').elementHandle()
    // Car browsers use viewport fullscreen. Chromium cannot resize a native
    // fullscreen test window; the decoder case below covers that API separately.
    if (carBrowser) await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true }))
    await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click()
    await page.waitForFunction(() => document.fullscreenElement || document.querySelector('.device-live-view:popover-open'))
    const bounds = await page.locator('.device-live-view').boundingBox()
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    assert(bounds && Math.abs(bounds.x) < 2 && Math.abs(bounds.y) < 2 && Math.abs(bounds.width - viewport.width) < 2 && Math.abs(bounds.height - viewport.height) < 2)
    assert(await canvasBeforeFullscreen.evaluate((element) => element.isConnected))
    await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click()
    await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.device-live-view:popover-open'))
    // Use touch events explicitly, including the synthetic double-click some browsers send.
    await page.locator('.device-live-stage').evaluate((element) => {
      for (let i = 0; i < 2; i++) element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 100 }))
      element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await page.waitForFunction(() => document.querySelector('.device-live-view[data-fullscreen="true"]'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.device-live-view[data-fullscreen="true"]'))
    assert.equal(await page.evaluate(() => window.testPeers.length), streamsBeforeFullscreen, 'Fullscreen preserves the video connection')
    if (carBrowser) {
      const peers = await page.evaluate(() => window.testPeers.length)
      await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('.workspace-landscape').waitFor({ state: 'hidden' })
      // Fullscreen now keeps the video in landscape even when the phone rotates.
      await page.locator('.device-live-view[data-fullscreen="true"]').waitFor()
      await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click()
      await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).waitFor({ state: 'visible' })
      await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click()
      await page.waitForFunction(() => document.fullscreenElement || document.querySelector('.device-live-view:popover-open'))
      await page.locator('.in-car-image').waitFor({ state: 'visible' })
      const portraitImage = await page.locator('.in-car-image').boundingBox()
      assert(portraitImage && portraitImage.width <= 391 && portraitImage.height <= 845, 'Portrait fullscreen shows the whole video')
      await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click()
      await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.device-live-view:popover-open'))
      await page.locator('.navigation-map[data-loaded="true"]').waitFor()
      await page.waitForTimeout(500)
      // Chromium previously hid a reflected rectangle of the map behind the opaque video canvas.
      const sample = await page.locator('.device-camera-pane').evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(innerHeight - rect.top - rect.height / 2) }
      })
      const png = (await page.screenshot()).toString('base64')
      const pixel = await page.evaluate(
        async ({ png, x, y }) => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }))
          const canvas = document.createElement('canvas')
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          const context = canvas.getContext('2d')
          context.drawImage(bitmap, 0, 0)
          bitmap.close()
          return [...context.getImageData(x, y, 1, 1).data]
        },
        { png, ...sample },
      )
      assert.deepEqual(pixel, [51, 102, 153, 255], 'Live video must not hide an unrelated part of the map after rotation')
      await page.setViewportSize({ width: 844, height: 390 })
      await page.locator('.workspace-landscape').waitFor()
      const before = await page.evaluate(() => window.testCameraFrames)
      await page.waitForFunction((count) => window.testCameraFrames > count + 5, before)
      assert.equal(await page.evaluate(() => window.testPeers.length), peers, 'Rotation preserves the video connection')
      assert.equal(await page.evaluate(() => document.fullscreenElement), null)
      assert(await page.getByRole('button', { name: 'Search destinations', exact: true }).isVisible())
      assert.equal(await page.locator('[data-tab="settings"] > span').isVisible(), false)
      await page.setViewportSize({ width: 1100, height: 790 })
    }
    // Demo sender plays a bundled file. Only the decoder path may play a received MediaStream.
    assert.equal(await page.evaluate(() => window.testPlayers.filter((video) => video.srcObject instanceof MediaStream).length), carBrowser ? 0 : 1)
    const connections = await page.evaluate(() => window.testPeers.length)
    for (let i = 0; i < 2; i++) {
      const before = await page.evaluate(() => window.testCameraFrames)
      await page.getByRole('button', { name: /^Camera:/ }).click()
      await page.waitForFunction((count) => window.testCameraFrames > count + 5, before)
    }
    assert.equal(await page.evaluate(() => window.testPeers.length), connections, 'Camera switches reuse the connection')
    await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click()
    await page.waitForFunction(() => document.fullscreenElement || document.querySelector('.device-live-view:popover-open'))
    await page.getByRole('button', { name: 'Close live view', exact: true }).click()
    await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.device-live-view'))
    await page.waitForFunction(() => window.testPeers.every((peer) => peer.connectionState === 'closed') && window.testPlayers.every((video) => video.paused && !video.srcObject))
    assert(await page.locator('.navigation-map-canvas').isVisible())
    await page.getByRole('button', { name: 'Live view', exact: true }).click()
    await page.getByRole('button', { name: 'Live view', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.waitForFunction(() => window.testPeers.every((peer) => peer.connectionState === 'closed'))
    await page.getByRole('button', { name: /^Developer/ }).click()
    assert.equal(await page.getByText('Browser audio test', { exact: true }).count(), 0)
    assert.equal(await page.getByText('Live video', { exact: true }).count(), 0)
    assert.deepEqual(errors, [])
    console.log('PASS', frameApi, 'WebRTC canvas, camera switching, no audio, cleanup, removed experiments')
    await context.close()
  }
} finally {
  await browser.close()
}
