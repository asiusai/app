// Isolated browser regression: generated media and logs, no device or storage access.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createServer, searchForWorkspaceRoot } from 'vite'
import { chromium } from 'playwright'

const root = await mkdtemp(join(tmpdir(), 'route-secondary-'))
const appRoot = fileURLToPath(new URL('..', import.meta.url))
let server, browser
try {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=20', '-t', '125', '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart', join(root, 'demo-road.mp4')])
  await writeFile(join(root, 'index.html'), '<div id="root"></div><script type="module" src="/test.tsx"></script>')
  await writeFile(
    join(root, 'test.tsx'),
    `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { RoutePlayer } from ${JSON.stringify(resolve(appRoot, 'src/route-player.tsx'))};
    import ${JSON.stringify(resolve(appRoot, 'src/routes.css'))};
    window.loads = [];
    const loadLog = async (segment, signal) => {
      window.loads.push(segment);
      await new Promise(resolve => setTimeout(resolve, 100));
      signal.throwIfAborted();
      return { source: 'qlog', gps: [], telemetry: [], frames: [], stateFrames: Array.from({length: 1201}, (_, i) => ({ time: segment * 60 + i / 20, speed: 42, enabled: false, monitoring: { activePolicy: 'vision', visionPolicyState: { faceDetected: true } } })), origins: { road: segment * 60 }, counts: {}, samples: {}, truncated: false };
    };
    createRoot(document.getElementById('root')).render(<RoutePlayer demo loadLog={loadLog} clip={{}} onClip={() => {}} />);
  `,
  )
  server = await createServer({
    configFile: false,
    root,
    resolve: { alias: { react: resolve(appRoot, 'node_modules/react'), 'react-dom': resolve(appRoot, 'node_modules/react-dom') } },
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [root, searchForWorkspaceRoot(appRoot)] } },
  })
  await server.listen()
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 844, height: 390 } })
  page.on('pageerror', (error) => console.error(error.message))
  await page.route('**/demo-driver.mp4', (route) => route.fulfill({ path: join(root, 'demo-road.mp4'), contentType: 'video/mp4' }))
  await page.goto(server.resolvedUrls.local[0])
  console.log('Checking overlay preload')
  await page.waitForFunction(() => window.loads?.includes(1))
  assert(await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => v.currentTime < 10), 'Preload must start well before the boundary')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.getByRole('button', { name: 'Second video' }).click()
  await page.getByRole('button', { name: 'Cabin', exact: true }).click()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  console.log('Checking secondary playback')
  await page.waitForFunction(() => {
    const a = document.querySelector('video[aria-label="Recorded drive"]'),
      b = document.querySelector('video[aria-label="Second video: Cabin"]')
    return b && !b.paused && Math.abs(a.currentTime - b.currentTime) < 0.3
  })
  await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => {
    v.pause()
    v.currentTime = 59.8
    v.playbackRate = 2
  })
  console.log('Checking paused seek')
  await page.waitForFunction(() => {
    const b = document.querySelector('video[aria-label="Second video: Cabin"]')
    return b.paused && Math.abs(b.currentTime - 59.8) < 0.1 && b.playbackRate === 2
  })
  await page.screenshot({ path: '/tmp/opencode/route-secondary-landscape.png' })
  await page.evaluate(() => {
    window.overlayGaps = 0
    window.checkOverlays = true
    const check = () => {
      const time = document.querySelector('video[aria-label="Recorded drive"]').currentTime
      if (time >= 59.8 && time <= 60.3 && (!document.querySelector('.route-video-speed') || !document.querySelector('.route-driver-monitoring'))) window.overlayGaps++
      if (window.checkOverlays) requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })
  await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => v.play())
  await page.waitForFunction(() => document.querySelector('video[aria-label="Recorded drive"]').currentTime > 60.2)
  assert.equal(await page.locator('.route-video-speed').count(), 1)
  assert.equal(await page.locator('.route-driver-monitoring').count(), 1)
  assert.equal(
    await page.evaluate(() => {
      window.checkOverlays = false
      return window.overlayGaps
    }),
    0,
    'Overlays must remain visible across the segment boundary',
  )
  await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => {
    v.pause()
    v.currentTime = 5
  })
  await page.waitForFunction(() => Math.abs(document.querySelector('video[aria-label="Second video: Cabin"]').currentTime - 5) < 0.1)
  await page.reload()
  await page.waitForSelector('video[aria-label="Second video: Cabin"]')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => !document.querySelector('.route-secondary-video').hidden)
  const inset = await page.locator('.route-secondary-video').boundingBox()
  assert(inset.x >= 0 && inset.x + inset.width <= 390, 'Inset fits a phone viewport')
  await page.screenshot({ path: '/tmp/opencode/route-secondary-portrait.png' })
  await page.locator('video[aria-label="Recorded drive"]').hover()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.getByRole('button', { name: /Second video/ }).click()
  await page.getByRole('button', { name: 'None', exact: true }).click()
  assert.equal(await page.locator('video[aria-label="Second video: Cabin"]').count(), 0)
  console.log('PASS: early overlay preload; secondary video sync, pause, seek, rate, persistence, and removal')
} finally {
  await browser?.close()
  await server?.close()
  await rm(root, { recursive: true, force: true })
}
