import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = process.env.TEST_URL || 'http://localhost:4100'
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1264, height: 900 }, serviceWorkers: 'block' })
const page = await context.newPage()
const errors = []
page.on('pageerror', error => errors.push(error.message))
const fixture = `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type;
window.__vite_plugin_react_preamble_installed__ = true;
const React = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react.js')).default;
const ReactDOM = (await import('/node_modules/.vite/dev-${new URL(origin).port}/deps/react-dom_client.js')).default;
const {DeviceWorkspace} = await import('/src/device-workspace.tsx');
import '/src/index.css';
window.setupRequests = [];
const client = {
  callMethod(device, method) {
    if (method === 'getVersion') return Promise.resolve({version:'test', fork:'openpilot', remote:'test', branch:'master', commit:'test', termsVersion:'1', trainingVersion:'1'});
    if (method === 'getParams') return new Promise((resolve, reject) => window.setupRequests.push({device, resolve, reject}));
    if (method === 'getRecentNavDestinations') return Promise.resolve([]);
    throw Error('Unexpected device method: ' + method);
  },
};
const root = ReactDOM.createRoot(document.getElementById('root'));
let device = 'startup-device', connected = true;
window.renderWorkspace = (nextDevice = device, nextConnected = connected) => {
  device = nextDevice; connected = nextConnected;
  root.render(React.createElement('div', {className:'device-app theme-dark', style:{height:'100dvh', display:'flex', flexDirection:'column'}}, React.createElement(DeviceWorkspace, {
    key:device, enabled:true, client, device, ignitionOff:true, networkConnected:connected,
    home:{connected, software:{}, liveState:{receivedAt:Date.now(), services:{deviceState:{started:false}}}},
    registration:{registered:true},
    header:(homeView) => React.createElement('div', {style:{height:60, display:'flex', justifyContent:'space-between'}}, 'Asius 1', homeView),
    onShare(){}, personality:{value:1, disabled:false, onChange(){}},
    activeTab:'home', onTab(){}, onRoute(){}, onSettings(){}, routePreview:null, routeSelection:'',
    children:() => null,
  })));
};
window.renderWorkspace();`

try {
  await context.route('**/__home_startup', route => route.fulfill({contentType:'text/html', body:`<div id="root"></div><script type="module">${fixture}</script>`}))
  await context.route('**/v1/nav/**', route => route.fulfill({json:{version:8, sources:{}, layers:[{id:'background', type:'background', paint:{'background-color':'#222'}}]}}))
  await page.goto(origin + '/__home_startup')
  await page.locator('.navigation-map[data-loaded="true"]').waitFor()
  await page.waitForFunction(() => window.setupRequests.length === 1)
  await page.evaluate(() => { window.initialMap = document.querySelector('.navigation-map') })
  assert.equal(await page.locator('.home-software-title, .home-actions, .device-setup').count(), 0)
  await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  await page.screenshot({path:'/tmp/asius-home-startup-checking.png'})

  // A failed setup read and its retry must keep the same Home map mounted.
  await page.evaluate(() => window.setupRequests.shift().reject(new Error('Temporary device timeout')))
  await page.waitForFunction(() => window.setupRequests.length === 1)
  assert(await page.evaluate(() => document.querySelector('.navigation-map') === window.initialMap))
  const status = {HasAcceptedTerms:'1', CompletedTrainingVersion:'1'}
  await page.evaluate(status => window.setupRequests.shift().resolve(status), status)
  await page.waitForTimeout(150)
  assert(await page.evaluate(() => document.querySelector('.navigation-map') === window.initialMap))

  // Device switching must not reuse the previous device's completed setup.
  await page.evaluate(() => window.renderWorkspace('new-device'))
  await page.waitForFunction(() => window.setupRequests.some(request => request.device === 'new-device'))
  await page.evaluate(status => window.setupRequests.find(request => request.device === 'new-device').resolve(status), {HasAcceptedTerms:null, CompletedTrainingVersion:null})
  await page.getByRole('heading', {name:'Terms and services'}).waitFor()
  assert(await page.getByRole('button', {name:'Routes', exact:true}).isDisabled())
  assert.equal(await page.locator('.home-software-title, .home-actions').count(), 0)

  await page.evaluate(() => window.renderWorkspace('new-device', false))
  await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  assert.equal(await page.getByRole('heading', {name:'Terms and services'}).count(), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({passed:true, pendingSetup:true, setupRetry:true, stableMap:true, deviceSwitch:true, requiredSetup:true, disconnected:true}))
} catch (error) {
  await page.screenshot({path:'/tmp/asius-home-startup-failed.png'})
  console.error(errors)
  throw error
} finally {
  await browser.close()
}
