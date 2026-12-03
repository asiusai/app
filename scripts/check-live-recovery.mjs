import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { writeFile, unlink } from 'node:fs/promises'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const fixture = new URL('../.live-recovery-test.html', import.meta.url)
// Vite transforms these imports. The fixture is removed after the browser test.
await writeFile(
  fixture,
  `<div id="root"></div><script type="module">
import { createElement, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { DeviceView } from './src/device-view.tsx';
const root = createRoot(document.getElementById('root'));
window.commits = 0;
window.showLive = (props) => root.render(createElement(Profiler, {id:'live', onRender:() => window.commits++}, createElement(DeviceView, props)));
window.closeLive = () => root.unmount();
</script>`,
)
const browser = await chromium.launch({ headless: true })
async function setup({ internet = 'error', network = true } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript((internet) => {
    window.calls = []
    window.peers = []
    window.videoFrames = 0
    window.internetMode = internet
    Object.defineProperty(window, 'VideoDecoder', { configurable: true, value: undefined })
    window.RTCPeerConnection = class {
      connectionState = 'new'
      signalingState = 'stable'
      iceGatheringState = 'complete'
      localDescription = { type: 'offer', sdp: 'offer' }
      constructor() {
        window.peers.push(this)
      }
      createDataChannel() {
        this.channel = { close() {}, send() {}, readyState: 'connecting' }
        return this.channel
      }
      addTransceiver() {
        return { setCodecPreferences() {} }
      }
      getTransceivers() {
        return []
      }
      async createOffer() {
        return this.localDescription
      }
      async setLocalDescription() {}
      async setRemoteDescription(answer) {
        this.connectionState = 'connected'
        this.onconnectionstatechange?.()
        if (answer.sdp !== 'success') return
        const canvas = new OffscreenCanvas(16, 9)
        canvas.getContext('2d').fillRect(0, 0, 16, 9)
        const jpeg = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())
        const key = await crypto.subtle.importKey('raw', window.liveKey.slice(0, 32), 'AES-GCM', false, ['encrypt'])
        let count = 0
        this.timer = setInterval(async () => {
          if (window.pauseFrames) return
          const record = new Uint8Array(14 + jpeg.length)
          const header = new DataView(record.buffer)
          record[0] = 1
          header.setUint32(1, ++count)
          record[5] = window.cameraIndex
          header.setUint32(6, jpeg.length)
          record.set(jpeg, 14)
          const iv = new Uint8Array(12)
          new DataView(iv.buffer).setUint32(8, count)
          const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('asius-live-v1') }, key, record)
          window.videoFrames++
          this.channel.onmessage({ data })
        }, 50)
      }
      close() {
        clearInterval(this.timer)
        this.connectionState = this.signalingState = 'closed'
      }
    }
  }, internet)
  await page.goto(`${origin}/.live-recovery-test.html`)
  await page.waitForFunction(() => !!window.showLive)
  await page.clock.install()
  await page.evaluate((network) => {
    window.props = {
      client: {
        publicKey: 'test-app',
        transportConnected: (kind) => kind === 'bluetooth' || network,
        callMethod: async (_device, method, params) => {
          window.calls.push(method)
          if (method === 'prepareLive') return { mode: 'internet', iceServers: [{ urls: 'stun:example.test' }], expiresAt: Date.now() + 3600000 }
          if (method === 'startStream') {
            const mode = window.internetMode
            if (mode === 'error') throw new Error('Device connection unavailable')
            if (mode === 'hang') return new Promise(() => {})
            window.cameraIndex = ['road', 'wideRoad', 'driver'].indexOf(params.cameras[0])
            window.liveKey = crypto.getRandomValues(new Uint8Array(64))
            return { sdp: mode, type: 'answer', liveKeys: btoa(String.fromCharCode(...window.liveKey)) }
          }
          return { success: 1 }
        },
      },
      device: 'test-device',
      networkConnected: network,
      home: { connected: true, liveState: { receivedAt: Date.now(), services: { deviceState: { networkType: 'wifi' } } } },
      playing: network,
      onPlayingChange(playing) {
        window.props = { ...window.props, playing }
        window.showLive(window.props)
      },
      onControls(section) {
        window.calls.push(`settings:${section}`)
      },
    }
    window.showLive(window.props)
  }, network)
  if (network) await page.waitForFunction(() => window.calls.includes('startStream'))
  return {
    page,
    errors,
    close: async () => {
      await page.evaluate(() => window.closeLive())
      await context.close()
      assert.deepEqual(errors, [])
    },
  }
}
const count = (page, method) => page.evaluate((method) => window.calls.filter((call) => call === method).length, method)
try {
  {
    const t = await setup({ internet: 'success', network: true })
    await t.page.clock.runFor(2000)
    const before = await t.page.evaluate(() => ({ frames: window.videoFrames, commits: window.commits }))
    await t.page.clock.runFor(2000)
    const after = await t.page.evaluate(() => ({ frames: window.videoFrames, commits: window.commits }))
    assert(after.frames - before.frames >= 30, 'Video continues at the original frame rate')
    assert(after.commits - before.commits <= 3, 'Unchanged video dimensions must not render the UI on every frame')
    await t.page.evaluate(() => {
      window.pauseFrames = true
    })
    await t.page.clock.runFor(2700)
    await t.page.locator('.in-car-image').waitFor({ state: 'hidden' })
    await t.page.evaluate(() => {
      window.pauseFrames = false
    })
    await t.page.clock.runFor(400)
    await t.page.locator('.in-car-image').waitFor({ state: 'visible' })
    assert.equal(await count(t.page, 'startStream'), 1, 'Fresh video recovers without replacing the connection')
    await t.close()
    console.log('PASS video rendering and stale-frame recovery', { frames: after.frames - before.frames, commits: after.commits - before.commits })
  }
  {
    const t = await setup({ network: false })
    await t.page.getByText('Connect the device to the internet to see live video.').waitFor()
    await t.page.getByRole('button', { name: 'Open network settings' }).click()
    assert.deepEqual(await t.page.evaluate(() => window.calls), ['settings:network'])
    await t.close()
    console.log('PASS Bluetooth-only viewer opens network settings')
  }
  {
    const t = await setup({ internet: 'success', network: true })
    await t.page.clock.runFor(2000)
    await t.page.evaluate(() => {
      window.props.networkConnected = false
      window.showLive({ ...window.props })
    })
    await t.page.clock.runFor(4000)
    await t.page.evaluate(() => {
      window.props = { ...window.props, networkConnected: true }
      window.showLive(window.props)
    })
    await t.page.clock.runFor(8000)
    assert.equal(await count(t.page, 'startStream'), 1)
    await t.page.locator('.in-car-image').waitFor({ state: 'visible' })
    await t.close()
    console.log('PASS a healthy video stream survives a brief relay reconnect')
  }
  for (const internet of ['error', 'hang']) {
    const t = await setup({ internet })
    await t.page.clock.runFor(internet === 'hang' ? 27000 : 11000)
    await t.page.waitForFunction(() => window.calls.filter((call) => call === 'startStream').length === 2)
    await t.page.clock.runFor(24000)
    await t.page.getByText(/Tap to retry\./).waitFor()
    assert.equal(await t.page.locator('.in-car-buffering-icon').count(), 0)
    const before = await t.page.evaluate(() => window.calls.length)
    await t.page.clock.runFor(60000)
    assert.equal(await t.page.evaluate(() => window.calls.length), before, 'Terminal failures must wait for an explicit retry')
    await t.page.getByRole('button', { name: 'Reconnect live view' }).click()
    await t.page.waitForFunction(() => window.calls.filter((call) => call === 'startStream').length === 3)
    await t.close()
    console.log('PASS visible error and explicit retry', internet)
  }
} finally {
  await browser.close()
  await unlink(fixture)
}
