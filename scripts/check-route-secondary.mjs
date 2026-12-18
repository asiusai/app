// Isolated browser regression: generated, device-signed plain recordings and logs, no device or storage access.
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
  // Three segments (60 s, 60 s, 5 s) of 20 fps video with 1 s fragments, as a device stores them.
  for (const [index, seconds] of [60, 60, 5].entries())
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=20', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'baseline', '-level:v', '3.0', '-g', '20', '-keyint_min', '20', '-sc_threshold', '0', '-movflags', 'empty_moov+frag_keyframe+default_base_moof', join(root, `segment-${index}.mp4`)])
  await writeFile(join(root, 'index.html'), '<div id="root"></div><script type="module" src="/test.tsx"></script>')
  await writeFile(
    join(root, 'test.tsx'),
    `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { RoutePlayer } from ${JSON.stringify(resolve(appRoot, 'src/route-player.tsx'))};
    import { generateKeypair, sha256Base64Url, signCanonical } from ${JSON.stringify(resolve(appRoot, 'src/storage/crypto.ts'))};
    import { signingPublicKeyFromPrivateKey } from ${JSON.stringify(resolve(appRoot, 'src/device/crypto.ts'))};
    import ${JSON.stringify(resolve(appRoot, 'src/routes.css'))};
    window.loads = [];
    // A plain recording: each file has a device-signed index of its fragments in the first 64 KiB.
    const keys = await generateKeypair();
    const owner = keys.publicKey;
    const boxes = (bytes) => {
      const view = new DataView(bytes.buffer, bytes.byteOffset), list = [];
      for (let at = 0; at < bytes.length; at += view.getUint32(at)) list.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), start: at });
      return list;
    };
    const store = async (path, file) => {
      // The fragments fill the file to its end: drop the random access box after them.
      const list = boxes(file), end = list.find((box) => box.type === 'mfra')?.start ?? file.length, mp4 = file.subarray(0, end);
      const fragments = [], bytes = new Uint8Array(65536 + mp4.length);
      bytes.set(mp4, 65536);
      const starts = list.filter((box) => box.type === 'moof').map((box) => box.start);
      fragments.push({ kind: 'init', offset: 65536, length: starts[0], sha256: await sha256Base64Url(mp4.subarray(0, starts[0])) });
      for (const [index, start] of starts.entries()) {
        const data = mp4.subarray(start, starts[index + 1] ?? end);
        fragments.push({ kind: 'media', offset: 65536 + start, length: data.length, sha256: await sha256Base64Url(data), timeMs: index * 1000, durationMs: 1000 });
      }
      const unsigned = { v: 2, signingKey: signingPublicKeyFromPrivateKey(keys.privateKey), alg: 'none', owner, path, codec: 'avc1.42c01e', contentType: 'video/mp4; codecs="avc1.42c01e"', plaintextLength: bytes.length, storedLength: bytes.length, checksumSha256: await sha256Base64Url(bytes), fragments };
      const index = new TextEncoder().encode(JSON.stringify({ ...unsigned, signature: await signCanonical(unsigned, keys.privateKey) }));
      new DataView(bytes.buffer).setUint32(0, 65536);
      bytes.set(new TextEncoder().encode('uuidASIUS-INDEX-V001'), 4);
      new DataView(bytes.buffer).setUint32(24, index.length);
      bytes.set(index, 28);
      return bytes;
    };
    const objects = new Map(), files = [];
    for (const segment of [0, 1, 2]) {
      const mp4 = new Uint8Array(await (await fetch('/segment-' + segment + '.mp4')).arrayBuffer());
      for (const name of ['qcamera.mp4', 'dcamera.mp4', 'ecamera.mp4']) {
        const path = 'recordings/test/files/' + segment + '/' + name, bytes = await store(path, mp4);
        objects.set(path, bytes);
        files.push({ path, segment, name, contentType: 'video/mp4', plaintextLength: bytes.length, storedLength: bytes.length, checksumSha256: await sha256Base64Url(bytes), uploadedAt: 1, encryption: 'none' });
      }
    }
    const client = {
      cencKey: async () => { throw new Error('plain recordings have no key') },
      downloadRange: async ({ path, offset, length }) => ({ bytes: objects.get(path).slice(offset, offset + length), download: { url: 'https://storage.invalid/' + path, method: 'GET', headers: {}, expiresAt: Date.now() + 60000, path } }),
    };
    const loadLog = async (segment, signal) => {
      window.loads.push(segment);
      await new Promise(resolve => setTimeout(resolve, 100));
      signal.throwIfAborted();
      return { source: 'qlog', metric: false, gps: [], telemetry: [], frames: [], stateFrames: Array.from({length: 1201}, (_, i) => ({ time: segment * 60 + i / 20, speed: 42, enabled: false, monitoring: { activePolicy: 'vision', visionPolicyState: { faceDetected: true } }, ...(segment === 0 && i < 400 ? { alert: 'Take Control\\nSteering limit exceeded', alertSeverity: 'critical' } : {}) })), origins: { road: segment * 60, driver: segment * 60 }, counts: {}, samples: {}, truncated: false };
    };
    createRoot(document.getElementById('root')).render(<RoutePlayer routeId="test" storage={{ client, owner, files }} loadLog={loadLog} clip={{}} onClip={() => {}} />);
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
  await page.goto(server.resolvedUrls.local[0])
  console.log('Checking overlay preload')
  await page.waitForFunction(() => window.loads?.includes(1))
  assert(await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => v.currentTime < 10), 'Preload must start well before the boundary')
  console.log('Checking the recorded HUD')
  await page.locator('.route-hud .home-speed[aria-label="Speed: 26 mph"]').waitFor()
  assert.match(await page.locator('.route-stage-alert').innerText(), /Take Control\s+Steering limit exceeded/)
  assert.equal(await page.locator('.route-video-frame.drive-border.is-error').count(), 1)
  const settingsButton = page.getByRole('button', { name: 'Playback settings', exact: true })
  const currentCamera = async () => {
    await settingsButton.click()
    const value = await page.getByRole('button', { name: /^Main/ }).innerText()
    await settingsButton.click()
    return value.trim()
  }
  await page.getByRole('button', { name: 'Show cabin camera' }).click()
  assert.equal(await currentCamera(), 'Main\nCabin')
  await page.getByRole('button', { name: 'Show the previous camera' }).click()
  assert.equal(await currentCamera(), 'Main\nPreview')
  assert.equal(await page.locator('.home-camera-pill').count(), 0, 'The route page has no camera selector on the video')
  await settingsButton.click()
  await page.getByRole('button', { name: /^Bottom left/ }).click()
  assert.equal(await page.getByRole('button', { name: 'Map', exact: true }).isDisabled(), true, 'No GPS, no map')
  await page.getByRole('button', { name: 'Bottom left', exact: true }).click()
  await settingsButton.click()
  const hud = await page.locator('.route-hud').boundingBox()
  const stage = await page.locator('.route-video-frame').boundingBox()
  assert.ok(Math.abs(hud.y - stage.y) < 1, 'Speed and monitoring sit at the top of the video')
  const controls = await page.locator('.route-video-controls').boundingBox()
  assert.ok(controls.y >= stage.y + stage.height - 1, 'Controls sit below the video')
  await settingsButton.click()
  await page.getByRole('button', { name: /^Bottom right/ }).click()
  await page.getByRole('button', { name: 'Cabin', exact: true }).click()
  await settingsButton.click()
  console.log('Checking secondary playback')
  await page.waitForFunction(() => {
    const a = document.querySelector('video[aria-label="Recorded drive"]'),
      b = document.querySelector('video[aria-label="Bottom right: Cabin"]')
    return b && !b.paused && Math.abs(a.currentTime - b.currentTime) < 0.3
  })
  await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => {
    v.pause()
    v.currentTime = 59.8
    v.playbackRate = 2
  })
  console.log('Checking paused seek')
  await page.waitForFunction(() => {
    const b = document.querySelector('video[aria-label="Bottom right: Cabin"]')
    return b.paused && Math.abs(b.currentTime - 59.8) < 0.1 && b.playbackRate === 2
  })
  await page.screenshot({ path: '/tmp/opencode/route-secondary-landscape.png' })
  await page.evaluate(() => {
    window.overlayGaps = 0
    window.checkOverlays = true
    const check = () => {
      const time = document.querySelector('video[aria-label="Recorded drive"]').currentTime
      if (time >= 59.8 && time <= 60.3 && (!document.querySelector('.route-hud .home-speed') || !document.querySelector('.route-driver-monitoring'))) window.overlayGaps++
      if (window.checkOverlays) requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })
  await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => v.play())
  await page.waitForFunction(() => document.querySelector('video[aria-label="Recorded drive"]').currentTime > 60.2)
  assert.equal(await page.locator('.route-hud .home-speed').count(), 1)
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
  await page.waitForFunction(() => Math.abs(document.querySelector('video[aria-label="Bottom right: Cabin"]').currentTime - 5) < 0.1)
  await page.reload()
  await page.waitForSelector('video[aria-label="Bottom right: Cabin"]')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => !document.querySelector('.route-secondary-video').hidden)
  const inset = await page.locator('.route-secondary-video').boundingBox()
  assert(inset.x >= 0 && inset.x + inset.width <= 390, 'Inset fits a phone viewport')
  await page.screenshot({ path: '/tmp/opencode/route-secondary-portrait.png' })
  await page.locator('video[aria-label="Recorded drive"]').hover()
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  await page.getByRole('button', { name: /^Bottom right/ }).click()
  await page.getByRole('button', { name: 'None', exact: true }).click()
  assert.equal(await page.locator('video[aria-label="Bottom right: Cabin"]').count(), 0)
  console.log('Checking saved slots without GPS')
  await page.evaluate(() => localStorage.setItem('asius.route-player.settings', JSON.stringify({ mainMap: true, cameraName: 'ecamera.mp4', bottomLeft: 'map', bottomRight: 'map' })))
  await page.reload()
  await page.locator('video[aria-label="Recorded drive"]').waitFor()
  assert.equal(await page.locator('.route-stage-map').count(), 0, 'Main falls back to video without GPS')
  assert.equal(await page.locator('video[aria-label="Recorded drive"]').getAttribute('class'), null, 'The Preview clock video shows as Main')
  assert.match(await page.locator('video[aria-label="Recorded drive"]').evaluate((v) => v.src || v.currentSrc), /blob:/)
  assert.equal(await page.locator('.route-inset').count(), 0, 'Unavailable corners show nothing')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: /^Main/ }).innerText(), 'Main\nMap', 'The saved choice stays Map')
  await page.getByRole('button', { name: 'Playback settings', exact: true }).click()
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('asius.route-player.settings'))).mainMap, true)
  console.log('PASS: early overlay preload; recorded HUD at the top, mph, alert, border, cabin toggle, Main and Bottom corner settings, controls below the video, Main map falls back to Preview without GPS; bottom right video sync, pause, seek, rate, persistence, and removal')
} finally {
  await browser?.close()
  await server?.close()
  await rm(root, { recursive: true, force: true })
}
