// Real Chromium-to-device WebRTC fixture, with the production React CAN panels.
// Start app/tools/cabana/tests/live-server.py before running this check.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
const origin = process.env.APP_ORIGIN ?? 'http://localhost:4100'
const fixture = process.env.CAN_FIXTURE_ORIGIN ?? 'http://127.0.0.1:4113'
const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/pair/demo`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /Developer/ }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).waitFor()
  const links = await page.locator('.device-section-links strong').allTextContents()
  assert.equal(links[links.indexOf('Terminal') + 1], 'Cabana')
  await page.getByRole('button', { name: /Cabana/ }).click()
  await page.locator('.route-can-message').first().waitFor({ timeout: 45000 })
  assert.equal(await page.locator('video').count(), 0)
  await page.getByRole('button', { name: 'Back to developer' }).click()
  await page.getByRole('button', { name: /Cabana/ }).waitFor()
  await page.close()

  const live = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  await live.context().grantPermissions(['local-network-access'])
  live.on('pageerror', (error) => errors.push(error.message))
  live.on('requestfailed', (request) => console.log('Request failed:', request.url(), request.failure()))
  live.on('console', (message) => {
    if (message.type() === 'error') console.log(message.text())
  })
  await live.route('**/__live_can_fixture', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace(/<script type="module" src="\/src\/index.tsx[^"]*"><\/script>/, '') })
  })
  await live.goto(`${origin}/__live_can_fixture`)
  await live.evaluate(async (fixture) => {
    const source = await (await fetch('/src/live-cabana.tsx')).text()
    const reactUrl = source.match(/from "([^"]*\/deps\/react\.js[^"]*)"/)[1]
    const { default: React } = await import(reactUrl)
    const shell = await (await fetch('/src/index.tsx')).text()
    const domUrl = shell.match(/from "([^"]*\/deps\/react-dom_client\.js[^"]*)"/)[1]
    const { default: ReactDOM } = await import(domUrl)
    await import('/src/index.css?import')
    await import('/src/device-workspace.css?import')
    const { default: LiveCabana } = await import('/src/live-cabana.tsx')
    const peers = [],
      channels = []
    const NativePeer = window.RTCPeerConnection
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config) {
        super(config)
        peers.push(this)
      }
      createDataChannel(...args) {
        const channel = super.createDataChannel(...args)
        channels.push(channel)
        channel.addEventListener('message', () => window.liveTest.packets++)
        return channel
      }
    }
    const offers = []
    const client = {
      publicKey: 'live-can-fixture',
      callMethod: async (_device, method, params) => {
        // Host candidates connect the loopback fixture without an external TURN service.
        if (method === 'prepareLive') return { mode: 'internet', iceServers: [{ urls: 'stun:127.0.0.1:9' }], expiresAt: Date.now() + 3600000 }
        if (method !== 'startStream') throw new Error('Unexpected RPC')
        offers.push(params)
        const response = await fetch(`${fixture}/offer`, { method: 'POST', body: JSON.stringify(params) })
        return response.json()
      },
    }
    const root = ReactDOM.createRoot(document.getElementById('root'))
    window.liveTest = {
      peers,
      channels,
      offers,
      packets: 0,
      root,
      render: (connected = true) =>
        root.render(
          React.createElement(
            'main',
            { className: 'device-app theme-dark', style: { height: '100dvh', '--device-header-height': '0px', '--page-gutter': '20px', '--page-top': '20px', '--page-bottom': '20px', '--page-gap': '16px' } },
            React.createElement('div', { className: 'device-page' }, React.createElement('section', { className: 'app-content flex min-h-0 flex-1 flex-col' }, React.createElement(LiveCabana, { client, device: 'fixture', connected }))),
          ),
        ),
    }
    window.liveTest.render()
  }, fixture)
  await live
    .locator('.route-can-message')
    .first()
    .waitFor({ timeout: 30000 })
    .catch(async (error) => {
      console.log(
        await live.locator('body').innerText(),
        await live.evaluate(() => ({ offers: window.liveTest?.offers.length, packets: window.liveTest?.packets, peers: window.liveTest?.peers.map((peer) => [peer.connectionState, peer.iceConnectionState]) })),
        errors,
      )
      throw error
    })
  await live.waitForFunction(() => window.liveTest.packets >= 100)
  await live.getByText('ford_lincoln_base_pt.dbc', { exact: true }).waitFor()
  assert.equal(await live.locator('video,audio').count(), 0)
  const transport = await live.evaluate(() => ({ offers: window.liveTest.offers, ordered: window.liveTest.channels[0].ordered, transceivers: window.liveTest.peers[0].getTransceivers().length }))
  assert.deepEqual(transport.offers[0].cameras, [])
  assert.deepEqual(transport.offers[0].bridge_services_out, ['can', 'carParams'])
  assert.ok(!/m=(audio|video)/.test(transport.offers[0].sdp))
  assert.equal(transport.transceivers, 0)
  assert.equal(transport.ordered, true)
  assert.match(await live.locator('.route-can-live-bytes').innerText(), /00\s*80\s*FF/)
  await live.getByRole('textbox', { name: 'Filter ID' }).fill('0x100')
  await live.locator('.route-can-message').click()
  await live.getByRole('combobox', { name: 'Message view' }).selectOption('logs')
  await live.getByRole('button', { name: 'Pause', exact: true }).click()
  const paused = await live.locator('.route-can-history').innerText()
  const packets = await live.evaluate(() => window.liveTest.packets)
  await live.waitForFunction((count) => window.liveTest.packets > count + 30, packets)
  assert.equal(await live.locator('.route-can-history').innerText(), paused)
  await live.getByRole('button', { name: 'Resume live', exact: true }).click()
  await live.waitForFunction((before) => document.querySelector('.route-can-history').innerText !== before, paused)
  await live.locator('.route-can-history button').nth(4).click()
  await live.getByRole('button', { name: 'Resume live', exact: true }).waitFor()
  await live.getByRole('button', { name: 'Resume live', exact: true }).click()
  await mkdir('/tmp/asius-live-cabana', { recursive: true })
  for (const width of [1440, 390]) {
    await live.setViewportSize({ width, height: 900 })
    if (width === 390) await live.getByRole('button', { name: 'Back to CAN messages' }).click()
    assert.ok(await live.locator('.route-can-message-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.ok(await live.locator('.app-content').evaluate((el) => el.scrollHeight <= el.clientHeight))
    await live.screenshot({ path: `/tmp/asius-live-cabana/${width}.png` })
  }
  await live.locator('.route-can-message').click()
  await live.evaluate(() => window.liveTest.channels[0].dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'can', encoding: 'base64', sequence: 999999, logMonoTime: '10000000000000001', valid: true, data: [] }) })))
  await live.getByRole('alert').filter({ hasText: 'CAN packet gap detected' }).waitFor()
  await live.getByRole('button', { name: 'Retry', exact: true }).click()
  await live.waitForFunction(() => window.liveTest.peers.length === 2 && window.liveTest.peers[1].connectionState === 'connected')
  await live.locator('.route-can-message').waitFor({ state: 'attached' })
  await live.evaluate(() => window.liveTest.render(false))
  await live.getByText('Connect the device over the internet to view live CAN.').waitFor()
  assert.ok(await live.evaluate(() => window.liveTest.peers.every((peer) => peer.connectionState === 'closed')))
  await live.evaluate(() => window.liveTest.render())
  await live.locator('.route-can-message').waitFor({ state: 'attached' })
  await live.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  assert.ok(await live.evaluate(() => window.liveTest.peers.every((peer) => peer.connectionState === 'closed')))
  await live.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await live.waitForFunction(() => window.liveTest.peers.length === 4 && window.liveTest.peers[3].connectionState === 'connected')
  await live.evaluate(() => window.liveTest.root.unmount())
  assert.ok(await live.evaluate(() => window.liveTest.peers.every((peer) => peer.connectionState === 'closed')))
  assert.deepEqual(errors, [])
  console.log('Live Cabana: developer link, real ordered WebRTC CAN, automatic DBC, exact bytes, no media, pause, frame selection, responsive layout, packet gaps, retry, offline state and cleanup passed.')
} finally {
  await browser.close()
}
