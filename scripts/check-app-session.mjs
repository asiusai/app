import assert from 'node:assert/strict'
import { chromium } from 'playwright'

// Exercise the composed hooks with delayed device RPCs and real React effects.
const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/session-refactor-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div id="root"></div><script type="module" src="/session-refactor-fixture.js"></script>',
    }),
  )
  await page.route('**/session-refactor-fixture.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
const React = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react.js')).default;
const {createRoot} = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react-dom_client.js')).default;
// Use Vite's exact module URL so the hook and harness share one router context.
const sessionSource = await (await fetch('/src/use-app-session.ts')).text();
const routerPath = sessionSource.split('"').find(part => part.startsWith('/node_modules/.vite/dev-${new URL(origin).port}/deps/react-router.js'));
const {BrowserRouter} = await import(routerPath);
const {useAppSession} = await import('/src/use-app-session.ts');
const {ControlsSettings} = await import('/src/controls-page.tsx');
const {NetworkSettings} = await import('/src/network-page.tsx');
localStorage.clear();
history.replaceState({}, '', '/first');
window.calls = [];
window.sessionCloseCount = 0;
window.pending = [];
window.delayNetwork = false;
const client = {
  publicKey: 'test-app', native: false,
  peers: {first: {publicKey:'first', label:'First'}, second: {publicKey:'second', label:'Second'}},
  configure(options) {
    window.calls.push(['configure', options.peer]);
    this.ontransportchange?.({kind:'web', connected:true, connecting:false});
    this.onpeeractivity?.('web', options.peer);
  },
  callMethod(peer, method, params) {
    window.calls.push([method, peer, params]);
    if (method === 'getNetworkState') {
      if (window.delayNetwork) return new Promise(resolve => window.pending.push({peer, resolve}));
      return Promise.resolve({networkType:'wifi', metered:'default', wifi:{ssid:peer, status:'connected'}, networks:[{ssid:"Garage",strength:70,secured:true,saved:false,connected:false,connecting:false,passwordRequired:true}], operation:{action:'',ssid:'',state:'idle',error:'',updatedAt:0}, localIp:'', localIps:[]});
    }
    if (method === 'getTailscaleState') return Promise.resolve({running:false, connected:false});
    if (method === 'getCapabilities') return Promise.resolve({os:{version:'18.17', methods:['getNetworkState', 'getTailscaleState', 'getSettings', 'setSettings']}, program:{name:'Program', version:'1', methods:['getParams', 'saveParams', 'getMessage', 'checkSoftwareUpdate', 'downloadSoftwareUpdate', 'installSoftwareUpdate', 'setUpdateBranch']}, software:{url:'https://example.com/owner/program.git', branch:'master'}});
    if (method === 'getParams') return Promise.resolve({UpdaterTargetBranch:'master'});
    if (method === 'getMessage') return Promise.resolve({[params.service]:{}});
    if (method === 'saveParams' && 'LongitudinalPersonality' in params.params) return new Promise(resolve => { window.finishPersonalitySave = resolve });
    if (method === 'saveParams') return Promise.resolve(null);
    throw Error('Unexpected method: ' + method);
  },
  close() { window.sessionCloseCount++; },
};
window.client = client;
function Harness() {
  const session = useAppSession({client, onIdentityReset() {}});
  window.session = session;
  if (session.mode === 'network') return React.createElement(NetworkSettings, {key: session.to, session});
  return session.mode === 'controls' ? React.createElement(ControlsSettings, {session}) : React.createElement('div', null, session.to + ':' + session.mode);
}
const root = createRoot(document.getElementById('root'));
window.unmount = () => root.unmount();
root.render(React.createElement(BrowserRouter, null, React.createElement(Harness)));
`,
    }),
  )
  await page.goto(`${origin}/session-refactor-test`)
  await page
    .waitForFunction(() => window.session?.settings.networkState?.wifi?.ssid === 'first')
    .catch(async (error) => {
      console.error(errors, await page.evaluate(() => ({ calls: window.calls, state: window.session && { status: window.session.status, peer: window.session.to } })))
      throw error
    })
  await page.evaluate(() => window.client.onevent('liveState', { busy: null, params: {}, services: { deviceState: {}, peripheralState: {} } }, 'first'))
  await page.waitForFunction(() => window.session.deviceDataFresh && !window.session.busyRestricted)
  await page.evaluate(() => window.session.setMode('controls'))
  const reportPersonality = (value) => page.evaluate((value) => {
    window.client.onevent('liveState', { busy: null, params: { LongitudinalPersonality: value }, services: { deviceState: {}, peripheralState: {} } }, 'first')
  }, value)
  const aggressive = page.getByRole('button', { name: 'Aggressive', exact: true })
  await reportPersonality(1)
  await aggressive.click()
  await reportPersonality(1)
  await page.evaluate(() => window.finishPersonalitySave({ LongitudinalPersonality: 'ok' }))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await reportPersonality(1)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await aggressive.getAttribute('aria-pressed'), 'true', 'cached telemetry after the save must not undo the tap')
  await reportPersonality('0')
  await page.waitForFunction(() => window.session.params.LongitudinalPersonality === '0')
  await reportPersonality(2)
  await page.getByRole('button', { name: 'Relaxed', pressed: true }).waitFor()
  await aggressive.click()
  await page.evaluate(() => window.finishPersonalitySave({ LongitudinalPersonality: 'error: rejected' }))
  await page.getByRole('button', { name: 'Relaxed', pressed: true }).waitFor()
  await page.getByText('No calibration data is available from the device yet.').waitFor()
  await page.evaluate(() => {
    const savedCalibration = { calStatus: 'recalibrating', calPerc: 35, rpyCalib: [0, 0.1, 0], height: [1.25] }
    window.client.onevent('liveState', { busy: null, savedCalibration, services: { deviceState: {}, peripheralState: {} } }, 'first')
  })
  await page.getByText('1.25 m').waitFor()
  await page.getByText('Waiting for current device data.').waitFor({ timeout: 6500 })
  assert.equal(await page.getByText('1.25 m').count(), 0)
  await page.evaluate(() => window.session.setMode('network'))
  await page.waitForFunction(() => window.session.mode === 'network')
  await page.evaluate(() => window.session.settings.saveParams({ VoiceAlertsEnabled: true }))
  await page.waitForFunction(() => window.session.params.VoiceAlertsEnabled === true)
  await page.getByRole('button', { name: 'Connect to Garage' }).click()
  await page.getByLabel('Wi-Fi password').fill('sample-password')
  await page.evaluate(() => {
    window.session.settings.setNetworkError('old device error')
    window.delayNetwork = true
  })
  await page.waitForFunction(() => window.pending.some((request) => request.peer === 'first'))
  await page.evaluate(() => window.session.selectPeerOnCurrentPage('second'))
  await page.waitForFunction(() => window.session.to === 'second' && window.session.mode === 'network')
  assert.deepEqual(
    await page.evaluate(() => ({
      fresh: window.session.deviceDataFresh,
      busy: window.session.deviceBusy ?? null,
      network: window.session.settings.networkState ?? null,
      error: window.session.settings.networkError,
      passwordPrompt: !!document.querySelector('#wifi-password'),
      closed: window.sessionCloseCount,
    })),
    { fresh: false, busy: null, network: null, error: '', passwordPrompt: false, closed: 0 },
  )
  await page.evaluate(() => {
    window.delayNetwork = false
    window.pending.splice(0).forEach(({ resolve }) => resolve({ capabilities: {}, wifi: { ssid: 'stale-first' } }))
  })
  await page.waitForFunction(() => window.session.settings.networkState?.wifi?.ssid === 'second')
  await page.evaluate(() => window.session.setMode('software'))
  await page.waitForFunction(() => window.session.settings.softwareUpdateState?.UpdaterTargetBranch === 'master')
  await page.evaluate(() => window.session.setMode('overview'))
  await page.waitForFunction(() => window.session.mode === 'overview')
  assert.equal(await page.evaluate(() => window.sessionCloseCount), 0, 'Page changes must not close the session')
  await page.evaluate(() => window.unmount())
  assert.equal(await page.evaluate(() => window.sessionCloseCount), 1, 'Unmount must close the session once')
  assert.deepEqual(errors, [])
  console.log('App session: parked calibration, page changes, settings writes, device reset, delayed RPC isolation, and teardown passed.')
} finally {
  await browser.close()
}
