import { parseArgs, stripVTControlCharacters } from 'node:util'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const { values } = parseArgs({
  options: {
    viewport: { type: 'string', default: 'all' },
    theme: { type: 'string', default: 'dark' },
    url: { type: 'string', default: 'http://localhost:4100' },
    output: { type: 'string', default: resolve(import.meta.dir, 'output') },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log('bun run --cwd app screenshots [--viewport mobile|landscape|tablet|tablet-portrait|tesla|desktop|all] [--theme light|dark|both] [--url http://localhost:4100] [--output PATH]')
  process.exit(0)
}
const profiles = {
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  landscape: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  tablet: { viewport: { width: 1024, height: 768 }, hasTouch: true, deviceScaleFactor: 1 },
  'tablet-portrait': { viewport: { width: 820, height: 1180 }, hasTouch: true, deviceScaleFactor: 1 },
  tesla: {
    viewport: { width: 1100, height: 700 },
    hasTouch: true,
    deviceScaleFactor: 1,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 Tesla/2026.26',
  },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
}
const selected = values.viewport === 'all' ? Object.keys(profiles) : values.viewport!.split(',')
if (selected.some((key) => !(key in profiles))) throw new Error(`Unknown viewport. Choose ${Object.keys(profiles).join(', ')}, or all.`)
const themes = values.theme === 'both' ? ['dark', 'light'] : [values.theme!]
if (themes.some((theme) => !['dark', 'light'].includes(theme))) throw new Error('Unknown theme. Choose light, dark, or both.')
const base = values.url!.replace(/\/$/, '')
const device = 'EWWJMCUDYtbmAAWV86rpzymokKmcAyQAvdBEgUh6uLSo'
const output = resolve(values.output!)
await mkdir(output, { recursive: true })
const images: { profile: string; state: string; src: string }[] = []
const failures: string[] = []
const browser = await chromium.launch({ headless: true })
try {
  for (const viewport of selected)
    for (const theme of themes) {
      const profile = `${viewport}-${theme}`
      const context = await browser.newContext({ ...profiles[viewport as keyof typeof profiles], colorScheme: theme as 'dark' | 'light', reducedMotion: 'reduce', locale: 'en-GB' })
      const page = await context.newPage()
      const usesSidebar = () => page.locator('.workspace-sidebar').isVisible()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname
        if (response.status() >= 400 && path.startsWith('/v1/nav/maps/')) errors.push(`Map resource ${response.status()}: ${path}`)
      })
      page.setDefaultTimeout(20000)
      await mkdir(resolve(output, profile), { recursive: true })
      const capture = async (state: string) => {
        await page.evaluate(() => document.fonts.ready)
        await page.mouse.move(1, 1)
        await page.waitForTimeout(350)
        if (state !== 'error' && (await page.locator('.navigation-map-canvas').isVisible())) {
          await page.locator('.navigation-map[data-loaded="true"]').waitFor()
          await page.waitForTimeout(700)
        }
        if (state !== 'error' && (await page.locator('.navigation-home').isVisible())) {
          const layout = await page.evaluate(() => {
            const stage = document.querySelector('.home-stage')!.getBoundingClientRect()
            const sheet = document.querySelector('.home-sheet')!.getBoundingClientRect()
            const hud = document.querySelector('.home-hud')!.getBoundingClientRect()
            const turn = document.querySelector('.navigation-guidance-wrap')?.getBoundingClientRect()
            const speed = document.querySelector('.home-speed, .home-state')?.getBoundingClientRect()
            const scrolled = document.querySelector('.navigation-home')!.scrollTop > 0
            return {
              sidebar: !!document.querySelector('.workspace-sidebar, .workspace-landscape'),
              sheetBelow: scrolled || sheet.top >= stage.bottom - 1,
              hudInside: hud.left >= stage.left - 1 && hud.right <= stage.right + 1 && hud.bottom <= stage.bottom + 1,
              turnClear: !turn || !speed || turn.bottom <= speed.top,
              visible: stage.left >= 0 && stage.right <= innerWidth && sheet.left >= 0 && sheet.right <= innerWidth + 1,
            }
          })
          if (!layout.sidebar) assert(layout.sheetBelow, `${state}: Home sheet covers the top view before scrolling`)
          assert(layout.hudInside, `${state}: Speed and driver monitoring leave the top view`)
          assert(layout.turnClear, `${state}: Next turn covers the speed`)
          assert(layout.visible, `${state}: Home is outside the available screen`)
          if (!layout.sidebar && (viewport === 'tesla' || viewport === 'landscape')) {
            assert(await page.locator('.workspace-landscape').isVisible())
            assert.equal(await page.locator('.device-bottom-tabs').count(), 0)
          }
        }
        if (state === '03-route-preview') {
          assert(
            await page.getByRole('button', { name: 'Go', exact: true }).evaluate((element) => {
              const rect = element.getBoundingClientRect()
              return rect.top >= 0 && rect.bottom <= innerHeight
            }),
            'Go must be visible without scrolling',
          )
        }
        const src = `${profile}/${state}.png`
        await page.screenshot({ path: resolve(output, src), animations: 'disabled' })
        images.push({ profile, state, src })
        console.log(`${profile}: ${state}`)
      }
      try {
        await page.goto(`${base}/${device}`)
        await page.getByRole('textbox', { name: 'Search destinations' }).waitFor()
        await page.locator('.navigation-map[data-loaded="true"]').waitFor()
        await page.waitForTimeout(3500)
        await capture('01-home')
        await page.getByRole('textbox', { name: 'Search destinations' }).click()
        await page.getByLabel('Recent destinations', { exact: true }).waitFor()
        await capture('01-home-recent-destinations')
        await page.mouse.click((await usesSidebar()) ? 900 : 200, 60)
        await page.locator('.navigation-search-area:not(.is-open)').waitFor()
        await page.getByRole('textbox', { name: 'Search destinations' }).click()
        await page.getByRole('textbox', { name: 'Search destinations' }).fill('Tallinn airport')
        await page.getByLabel('Search results').getByRole('button').first().waitFor()
        await capture('02-home-search')
        if (viewport === 'mobile') {
          await page.setViewportSize({ width: 390, height: 400 })
          await capture('02-home-search-keyboard')
          await page.setViewportSize(profiles.mobile.viewport)
        }
        await page.getByLabel('Search results').getByRole('button').first().click()
        await page
          .getByRole('button', { name: /^(Recommended|Alternative) route/ })
          .first()
          .waitFor()
        await page.locator('.navigation-map[data-navigating="false"][data-route="true"]').waitFor()
        await capture('03-route-preview')
        await page.getByRole('button', { name: 'Go', exact: true }).click()
        await page.getByRole('button', { name: 'End route', exact: true }).waitFor()
        const routeLine = page.locator('.navigation-map[data-route="true"]')
        await routeLine.waitFor()
        assert.equal(await page.getByRole('button', { name: 'Navigate', exact: true }).count(), 0)
        assert.equal(await page.getByRole('textbox', { name: 'Search destinations' }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'End route', exact: true }).innerText(), '')
        await page.locator('.navigation-map[data-navigating="true"]').waitFor({ timeout: 1500 })
        await page.getByLabel('Next turn', { exact: true }).waitFor()
        await capture('04-home-navigation')
        await page.getByRole('button', { name: 'Show directions', exact: true }).click()
        await page.getByLabel('Route directions', { exact: true }).waitFor()
        assert.equal(await page.getByLabel('Route directions', { exact: true }).evaluate((element) => getComputedStyle(element).scrollbarWidth), 'none')
        assert.equal(await page.getByRole('textbox', { name: 'Search destinations' }).count(), 0)
        await capture('04-home-directions')
        await page.getByRole('button', { name: 'Hide directions', exact: true }).click()
        await page.getByLabel('Route directions', { exact: true }).waitFor({ state: 'hidden' })
        assert.equal(await page.getByRole('dialog', { name: 'Route preview' }).count(), 0)
        assert(await page.locator('.home-sheet .navigation-trip-summary').isVisible())
        assert.equal(await page.getByRole('textbox', { name: 'Search destinations' }).count(), 0)
        if (viewport === 'mobile') {
          await page.setViewportSize({ width: 844, height: 390 })
          await page.locator('.workspace-landscape').waitFor()
          await capture('04-home-navigation-landscape')
          await page.setViewportSize(profiles.mobile.viewport)
          await page.locator('.workspace-landscape').waitFor({ state: 'hidden' })
        }
        await page
          .locator('.home-shortcuts')
          .getByRole('button', { name: 'Settings', exact: true })
          .click()
        await page.getByRole('button', { name: 'Back to Home', exact: true }).click()
        await routeLine.waitFor()
        await page.getByRole('button', { name: 'End route', exact: true }).click()
        await page.getByRole('button', { name: 'End route', exact: true }).waitFor({ state: 'hidden' })
        await routeLine.waitFor({ state: 'hidden' })
        await page
          .locator('.home-shortcuts')
          .getByRole('button', { name: 'Settings', exact: true })
          .click()
        await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
        await capture('05-settings')
        for (const [section, label] of [
          ['controls', 'Controls'],
          ['network', 'Network'],
          ['access', 'Access'],
          ['software', 'Software'],
          ['developer', 'Developer settings'],
          ['params', 'Parameters'],
        ] as const) {
          await page.goto(`${base}/${device}/${section}`)
          await page.getByRole('heading', { name: label, exact: true }).first().waitFor()
          await page.waitForTimeout(1500)
          await capture(`06-settings-${section}`)
        }
        await page.getByRole('button', { name: 'Back to settings', exact: true }).click()
        await page.getByRole('button', { name: 'Back to Home', exact: true }).click()
        await page
          .locator('.home-shortcuts')
          .getByRole('button', { name: /^(Routes|Drives)$/ }).first()
          .click()
        await page.getByRole('heading', { name: 'Routes', exact: true }).waitFor()
        await page.waitForTimeout(1200)
        await capture('07-routes')
        await page.locator('.route-selector-list > button').first().click()
        await page.locator('.route-hud .home-speed').waitFor({ timeout: 30000 })
        await page.locator('video[aria-label="Recorded drive"]').evaluate((video: HTMLVideoElement) => video.pause())
        await capture('07-route-recording')
        await page.getByRole('tab', { name: 'Route', exact: true }).click()
        await page.getByRole('region', { name: 'Recorded route map' }).waitFor()
        await capture('07-route-map')
        await page.getByRole('tab', { name: 'Files', exact: true }).click()
        await page.goto(`${base}/${device}`)
        await page.getByRole('button', { name: 'Camera', exact: true }).click()
        assert.equal(await page.getByRole('button', { name: 'Camera', exact: true }).getAttribute('aria-pressed'), 'true')
        await page.waitForTimeout(2500)
        await page.locator('.device-camera-pane .device-live-view').waitFor()
        await page.locator('.in-car-image').waitFor({ state: 'visible', timeout: 30000 })
        await page.locator('.home-driver-toggle').waitFor()
        await capture('08-live')
        assert.equal(await page.getByRole('button', { name: /Disconnect video/i }).count(), 0)
        if (viewport === 'mobile') {
          await page.setViewportSize({ width: 844, height: 390 })
          await page.locator('.workspace-landscape').waitFor()
          assert(await page.locator('.home-hud').isVisible())
          assert(await page.getByRole('textbox', { name: 'Search destinations' }).isVisible())
          assert.equal(await page.locator('.device-bottom-tabs').count(), 0)
          await capture('08-live-landscape')
          await page.setViewportSize(profiles.mobile.viewport)
          await page.locator('.workspace-landscape').waitFor({ state: 'hidden' })
        }
        const cameraPane = await page.locator('.device-camera-pane').elementHandle()
        await page.getByRole('textbox', { name: 'Search destinations' }).click()
        await page.getByLabel('Recent destinations', { exact: true }).getByRole('button').first().click()
        await page
          .getByRole('button', { name: /^(Recommended|Alternative) route/ })
          .first()
          .waitFor()
        await page.getByRole('button', { name: 'Go', exact: true }).click()
        await page.getByRole('button', { name: 'End route', exact: true }).waitFor()
        await page.getByLabel('Next turn', { exact: true }).waitFor()
        assert(await cameraPane?.evaluate((element) => element.isConnected), 'Starting navigation must preserve the live camera panel')
        assert.equal(await page.getByRole('button', { name: 'Camera', exact: true }).getAttribute('aria-pressed'), 'true')
        await capture('08-live-navigation')
        await page.getByRole('button', { name: 'End route', exact: true }).click()
        assert(await cameraPane?.evaluate((element) => element.isConnected), 'Ending navigation must preserve the live camera panel')
        await page.getByRole('button', { name: 'Map', exact: true }).click()
        await page.getByRole('textbox', { name: 'Search destinations' }).waitFor()
        await capture('09-home-return')
        if (errors.length) failures.push(`${profile}: ${[...new Set(errors)].join('; ')}`)
      } catch (error) {
        failures.push(`${profile}: ${error instanceof Error ? error.message : error}`)
        try {
          const src = `${profile}/error.png`
          await page.screenshot({ path: resolve(output, src) })
          images.push({ profile, state: 'error', src })
        } catch {
          /* Keep the report if the page closed or restarted. */
        }
      } finally {
        await context.close()
      }
    }
} finally {
  await browser.close()
}
const escapeHtml = (text: string) => stripVTControlCharacters(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
await Bun.write(resolve(output, 'report.json'), JSON.stringify({ base, createdAt: new Date().toISOString(), images, failures }, null, 2))
await Bun.write(
  resolve(output, 'index.html'),
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Asius app screenshots</title><style>
body{margin:0;padding:28px;background:#111113;color:#eee;font:15px system-ui}h1{font-size:24px}nav{position:sticky;top:0;background:#111113;padding:12px 0;display:flex;gap:16px}a{color:#78afff}section{padding-top:20px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px}figure{margin:0;min-width:0;background:#202023;border-radius:12px;padding:12px}img{display:block;width:100%;max-height:640px;object-fit:contain;object-position:top}figcaption{padding:0 0 10px}pre{color:#ff8888;white-space:pre-wrap}</style><h1>Asius app screenshots</h1><p>${escapeHtml(base)} - ${new Date().toISOString()}</p><nav>${[...new Set(images.map((image) => image.profile))].map((profile) => `<a href="#${profile}">${profile}</a>`).join('')}</nav>${failures.length ? `<pre>${escapeHtml(failures.join('\n'))}</pre>` : ''}${[
    ...new Set(images.map((image) => image.profile)),
  ]
    .map(
      (profile) =>
        `<section id="${profile}"><h2>${profile}</h2><main>${images
          .filter((image) => image.profile === profile)
          .map((image) => `<figure><figcaption>${image.state}</figcaption><a href="${image.src}"><img src="${image.src}" loading="lazy" alt="${image.state}"></a></figure>`)
          .join('')}</main></section>`,
    )
    .join('')}</html>`,
)
console.log(`Gallery: ${resolve(output, 'index.html')}`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
}
