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
const {deviceFeatures} = await import('/src/device-capabilities.ts');
const {OPENPILOT_METHODS} = await import('/src/openpilot-methods.ts');
const software = {url:'https://example.com/owner/program.git', branch:'master'};
const capabilities = {os:{version:'18.17'}, program:{name:'Program', version:'1', methods:Object.keys(OPENPILOT_METHODS)}, software};
window.calls = [];
const client = {
  callMethod(device, method, params) {
    window.calls.push({device, method, params});
    if (method === 'getRecentNavDestinations') return Promise.resolve([]);
    if (method === 'installSoftware') return new Promise((resolve, reject) => { window.install = {resolve, reject}; });
    throw Error('Unexpected device method: ' + method);
  },
};
const root = ReactDOM.createRoot(document.getElementById('root'));
let state = {device:'startup-device', connected:true, onboarding:undefined, installed:true};
window.renderWorkspace = (next = {}) => {
  state = {...state, ...next};
  const {device, connected, onboarding, installed} = state;
  const features = deviceFeatures(installed ? capabilities : {...capabilities, program:null, software:null});
  root.render(React.createElement('div', {className:'device-app theme-dark', style:{height:'100dvh', display:'flex', flexDirection:'column'}}, React.createElement(DeviceWorkspace, {
    key:device, enabled:true, client, device, networkConnected:connected,
    home:{connected, softwareUpdate:{}, software:installed ? software : null, features, liveState:{receivedAt:Date.now(), onboarding, services:{deviceState:{started:false}}}},
    registration:{registered:true},
    header:(homeView) => React.createElement('div', {style:{height:60, display:'flex', justifyContent:'space-between'}}, 'Asius 1', homeView),
    onShare(){}, onSoftwareChange(){ window.softwareChanged = (window.softwareChanged ?? 0) + 1 }, personality:{value:1, disabled:false, onChange(){}},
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
  await page.evaluate(() => { window.initialMap = document.querySelector('.navigation-map') })
  assert.equal(await page.locator('.home-software-title, .home-actions, .device-setup').count(), 0)
  await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  await page.screenshot({path:'/tmp/asius-home-startup-checking.png'})

  // The program reports setup in its live state. A completed report keeps the same Home map mounted.
  const complete = {termsVersion:'1', trainingVersion:'1', termsAccepted:true, trainingCompleted:true, complete:true}
  await page.evaluate(onboarding => window.renderWorkspace({onboarding}), complete)
  await page.waitForTimeout(150)
  assert(await page.evaluate(() => document.querySelector('.navigation-map') === window.initialMap))

  // Device switching must not reuse the previous device's completed setup.
  await page.evaluate(onboarding => window.renderWorkspace({device:'new-device', onboarding}), {...complete, termsAccepted:false, trainingCompleted:false, complete:false})
  await page.getByRole('heading', {name:'Terms and services'}).waitFor()
  assert.equal(await page.locator('.home-software-title, .home-actions').count(), 0)

  await page.evaluate(() => window.renderWorkspace({connected:false}))
  await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  assert.equal(await page.getByRole('heading', {name:'Terms and services'}).count(), 0)

  // A device without software asks for a repository. There is no default.
  await page.evaluate(() => window.renderWorkspace({device:'empty-device', connected:true, onboarding:undefined, installed:false}))
  await page.getByRole('heading', {name:'Choose software'}).waitFor()
  assert.equal(await page.locator('.navigation-map').count(), 0)
  assert.equal(await page.getByLabel('Repository URL').inputValue(), '')
  assert.equal(await page.getByLabel('Branch (optional)').inputValue(), '')
  const install = page.getByRole('button', {name:'Install', exact:true})
  assert(await install.isDisabled())
  await page.getByLabel('Repository URL').fill('https://example.com/owner/program.git')
  await install.click()
  await page.getByText('The device downloads the repository.', {exact:false}).waitFor()
  await page.evaluate(() => window.install.reject(new Error('The repository has no launch.sh in its root folder')))
  await page.getByText('The repository has no launch.sh file in its root folder.', {exact:false}).waitFor()
  await install.click()
  await page.evaluate(() => window.install.resolve({url:'https://example.com/owner/program.git'}))
  await page.waitForFunction(() => window.softwareChanged === 1)
  assert.deepEqual((await page.evaluate(() => window.calls.filter(call => call.method === 'installSoftware'))).map(call => call.params), [{url:'https://example.com/owner/program.git'}, {url:'https://example.com/owner/program.git'}])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({passed:true, stableMap:true, deviceSwitch:true, requiredSetup:true, disconnected:true, chooseSoftware:true}))
} catch (error) {
  await page.screenshot({path:'/tmp/asius-home-startup-failed.png'})
  console.error(errors)
  throw error
} finally {
  await browser.close()
}
