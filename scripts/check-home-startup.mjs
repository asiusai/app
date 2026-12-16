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
const {AGENT_METHOD_SCHEMAS, DEVICE_METHODS} = await import('/src/device-methods.ts');
const software = {url:'https://example.com/owner/program.git', branch:'master'};
const capabilities = {os:{version:'18.17', methods:Object.keys(AGENT_METHOD_SCHEMAS)}, program:{name:'Program', version:'1', methods:Object.keys(DEVICE_METHODS)}, software};
window.calls = [];
const client = {
  callMethod(device, method, params) {
    window.calls.push({device, method, params});
    if (method === 'getRecentNavDestinations') return Promise.resolve([]);
    if (method === 'getOnboarding') return Promise.resolve({terms:{version:'1', title:'Terms and services', url:'https://example.com/terms', items:['Read the terms.']}, training:{version:'1', pages:[]}});
    if (method === 'installSoftware') return new Promise((resolve, reject) => { window.install = {resolve, reject}; });
    if (method === 'getSoftwareBranches') {
      if (params.url === 'asiusai/openpilot') return Promise.resolve({url:'https://github.com/asiusai/openpilot', default:'master', branches:['master', 'release']});
      if (params.url === 'https://example.com/owner/program.git') return Promise.resolve({url:params.url, default:'main', branches:['main', 'beta']});
      return Promise.reject(new Error('Cannot read the repository: fatal: repository not found'));
    }
    throw Error('Unexpected device method: ' + method);
  },
};
const root = ReactDOM.createRoot(document.getElementById('root'));
let state = {device:'startup-device', connected:true, onboarding:undefined, installed:true, program:'running', softwareInstall:undefined};
window.renderWorkspace = (next = {}) => {
  state = {...state, ...next};
  const {device, connected, onboarding, installed, program, softwareInstall} = state;
  // program: 'running' reports its methods, 'stopped' is installed but not connected to the agent, 'unknown' has no capability reply yet.
  const features = deviceFeatures(!installed ? {...capabilities, program:null, software:null} : program === 'stopped' ? {...capabilities, program:null} : program === 'unknown' ? undefined : capabilities);
  root.render(React.createElement('div', {className:'device-app theme-dark', style:{height:'100dvh', display:'flex', flexDirection:'column'}}, React.createElement(DeviceWorkspace, {
    key:device, enabled:true, client, device, networkConnected:connected,
    home:{connected, softwareUpdate:{}, software:installed ? software : null, softwareInstall, features, liveState:{receivedAt:Date.now(), onboarding, services:{deviceState:{started:false}}}},
    registration:{registered:true},
    header:(homeView) => React.createElement('div', {style:{height:60, display:'flex', justifyContent:'space-between'}}, 'Asius 1', homeView),
    wifiSetup:(onContinue) => React.createElement('section', {className:'device-setup', 'aria-label':'Wi-Fi step'}, React.createElement('div', {className:'setup-content'}, React.createElement('h1', null, 'Connect to Wi-Fi'), React.createElement('button', {onClick:onContinue}, 'Continue'))),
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

  // Installed software keeps the full Home driving UI (map, camera switch, search, personality, shortcuts)
  // also before the capability reply and while the program is stopped, without firing program RPCs until ready.
  for (const program of ['unknown', 'stopped']) {
    const beforeCalls = await page.evaluate(() => window.calls.length)
    await page.evaluate(program => window.renderWorkspace({device:'program-' + program, connected:true, onboarding:undefined, program}), program)
    await page.locator('.navigation-map').waitFor()
    await page.locator('.home-hud').waitFor()
    await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
    await page.getByRole('button', {name:'Camera', exact:true}).waitFor()
    await page.getByRole('button', {name:'Drives'}).waitFor()
    await page.waitForTimeout(100)
    assert.equal(await page.evaluate(() => window.calls.length), beforeCalls, program + ' must not call program RPCs before ready')
  }
  await page.evaluate(() => window.renderWorkspace({device:'program-running', program:'running'}))
  await page.getByRole('textbox', {name:'Search destinations'}).waitFor()
  await page.getByRole('button', {name:'Camera', exact:true}).waitFor()

  // A device without software offers asiusai/openpilot first, reads its branches, and installs the chosen branch.
  await page.evaluate(() => window.renderWorkspace({device:'empty-device', connected:true, onboarding:undefined, installed:false}))
  // As on the comma four: Wi-Fi first, then the software choice.
  await page.getByRole('heading', {name:'Connect to Wi-Fi'}).waitFor()
  assert.equal(await page.getByRole('heading', {name:'Choose software'}).count(), 0)
  await page.getByRole('button', {name:'Continue'}).click()
  await page.getByRole('heading', {name:'Choose software'}).waitFor()
  await page.getByRole('button', {name:'Back to Wi-Fi'}).click()
  await page.getByRole('heading', {name:'Connect to Wi-Fi'}).waitFor()
  await page.getByRole('button', {name:'Continue'}).click()
  await page.getByRole('heading', {name:'Choose software'}).waitFor()
  assert.equal(await page.locator('.navigation-map').count(), 0)
  // Without software, Home is only the software choice: no shortcuts, no device details.
  for (const name of ['Drives', 'Settings', 'Share']) assert.equal(await page.getByRole('button', {name}).count(), 0, name)
  assert.equal(await page.locator('.device-home').count(), 0)
  assert(await page.getByRole('radio', {name:/openpilot/}).isChecked())
  const branch = page.getByRole('combobox', {name:'Branch'})
  await branch.waitFor()
  assert.equal(await branch.inputValue(), 'master')
  await branch.selectOption('release')
  // Another repository: a bad name shows an inline error and keeps Install disabled.
  await page.getByText('Other Git repository').click()
  assert(await page.getByRole('radio', {name:/Other Git repository/}).isChecked())
  await page.getByLabel('Repository', {exact:true}).fill('owner/missing')
  // The app shows the device message as it is.
  await page.getByText('Cannot read the repository: fatal: repository not found', {exact:false}).waitFor()
  const other = page.getByRole('button', {name:/^Install /})
  assert(await other.isDisabled())
  await page.getByLabel('Repository', {exact:true}).fill('https://example.com/owner/program.git')
  await branch.waitFor()
  assert.equal(await branch.inputValue(), 'main')
  await page.getByRole('button', {name:'Install owner/program'}).click()
  await page.getByText('The device downloads and installs the program.', {exact:false}).waitFor()
  await page.evaluate(() => window.install.reject(new Error('The repository has no launch.sh in its root folder')))
  await page.getByText('The repository has no launch.sh in its root folder', {exact:false}).waitFor()
  await page.getByRole('button', {name:'Try again'}).click()
  await page.evaluate(() => window.install.resolve({url:'https://example.com/owner/program.git'}))
  await page.waitForFunction(() => window.softwareChanged === 1)
  // Reconnecting while an install runs goes straight to the progress view, not back to Wi-Fi.
  await page.evaluate(() => window.renderWorkspace({device:'installing-device', connected:true, onboarding:undefined, installed:false, softwareInstall:{state:'installing', url:'https://example.com/owner/program.git', branch:'main'}}))
  await page.getByText('Installing…').waitFor()
  assert.equal(await page.getByRole('heading', {name:'Connect to Wi-Fi'}).count(), 0)
  assert.deepEqual((await page.evaluate(() => window.calls.filter(call => call.method === 'installSoftware'))).map(call => call.params), [{url:'https://example.com/owner/program.git', branch:'main'}, {url:'https://example.com/owner/program.git', branch:'main'}])
  assert.deepEqual((await page.evaluate(() => window.calls.filter(call => call.method === 'getSoftwareBranches'))).map(call => call.params.url), ['asiusai/openpilot', 'asiusai/openpilot', 'owner/missing', 'https://example.com/owner/program.git'])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({passed:true, stableMap:true, deviceSwitch:true, requiredSetup:true, disconnected:true, programStates:true, chooseSoftware:true}))
} catch (error) {
  await page.screenshot({path:'/tmp/asius-home-startup-failed.png'})
  console.error(errors)
  throw error
} finally {
  await browser.close()
}
