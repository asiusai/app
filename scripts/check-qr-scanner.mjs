// Run against a separate local Vite server. No real camera or device is used.
import { chromium } from 'playwright'
import QRCode from 'qrcode'

const origin = process.argv[2] ?? 'http://127.0.0.1:4186'
if (!['127.0.0.1', 'localhost'].includes(new URL(origin).hostname)) throw new Error('Use a local test server')
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: () => { throw new Error('Unexpected Bluetooth request') } } })
  })
  const wasm = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('.wasm')) wasm.push(request.url())
  })
  await page.goto(origin)
  for (const label of ['With QR code', 'Try a demo']) {
    const box = await page.getByRole('button', { name: label }).boundingBox()
    if (!box || box.y < 0 || box.y + box.height > 844) throw new Error(`${label} is outside the viewport`)
  }
  const bluetooth = page.getByRole('button', { name: /bluetooth/i })
  if (await bluetooth.count()) throw new Error('Web welcome offers Bluetooth pairing')
  await page.screenshot({ path: '/tmp/qr-welcome.png' })
  await page.goto(`${origin}/pair/bluetooth`)
  await page.waitForURL(`${origin}/pair`)
  await page.getByRole('heading', { name: 'Pair new device' }).waitFor()
  if (await bluetooth.count()) throw new Error('Web pairing chooser offers Bluetooth')
  await page.getByRole('button', { name: 'With QR code' }).click()
  await page.getByRole('button', { name: 'Show QR', pressed: true }).waitFor()
  await page.getByRole('button', { name: 'Scan QR' }).waitFor()
  await page.goto(origin)
  const value = `https://app.asius.ai/pair/approve#screen=${'1'.repeat(43)}.${'ab'.repeat(32)}`
  const qr = await QRCode.toDataURL(value, { width: 640, margin: 4 })
  await page.evaluate(
    async ({ qr }) => {
      const { default: React } = await import(`/node_modules/.vite/dev-${location.port}/deps/react.js`)
      const { default: ReactDOM } = await import(`/node_modules/.vite/dev-${location.port}/deps/react-dom_client.js`)
      const { QRScanner } = await import('/src/pairing-qr.tsx')
      const image = new Image()
      image.src = qr
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 640
      canvas.getContext('2d').drawImage(image, 0, 0, 640, 640)
      const stream = canvas.captureStream(10)
      window.testTracks = stream.getTracks()
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => stream, configurable: true })
      const target = document.createElement('div')
      target.style.cssText = 'position:fixed;inset:0;background:#09090b;z-index:9999;padding:20px'
      document.body.append(target)
      ReactDOM.createRoot(target).render(
        React.createElement(QRScanner, {
          onUrl: (value) => {
            window.scannedCode = value
            return true
          },
        }),
      )
    },
    { qr },
  )
  await page.waitForFunction((expected) => window.scannedCode === expected, value)
  if (!(await page.evaluate(() => window.testTracks.every((track) => track.readyState === 'ended')))) throw new Error('Camera did not stop after scanning')
  if (!wasm.length || wasm.some((url) => new URL(url).origin !== origin)) throw new Error('Scanner did not use the bundled decoder')
  console.log('PASS mobile choices, actual QR decoding, local WASM, and camera cleanup')
} finally {
  await browser.close()
}
