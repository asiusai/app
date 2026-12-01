import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import sharp from 'sharp'

const root = resolve(import.meta.dir, '..')
const source = join(root, 'resources/icon.svg')
const background = '#181a23'
const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background } })
const densities = ['ldpi', 'mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']

async function save(path: string, data: Uint8Array | string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
}

async function splash(width: number, height: number, logoWidth: number) {
  const logo = await sharp(source).resize(logoWidth).toBuffer()
  return solid(width, height)
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toBuffer()
}

async function android() {
  const res = join(root, 'android/app/src/main/res')
  const manifest = await readFile(join(res, '../AndroidManifest.xml'), 'utf8')
  if (!manifest.includes('android:icon="@mipmap/ic_launcher"') || !manifest.includes('android:roundIcon="@mipmap/ic_launcher_round"')) {
    throw new Error('AndroidManifest.xml must use the generated launcher icons')
  }
  for (const [index, density] of densities.entries()) {
    const size = [36, 48, 72, 96, 144, 192][index]
    const adaptive = [81, 108, 162, 216, 324, 432][index]
    const dir = join(res, `mipmap-${density}`)
    const icon = await sharp(source).resize(size, size).toBuffer()
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#ffffff"/></svg>`)
    await save(
      join(dir, 'ic_launcher.png'),
      await sharp(icon)
        .resize(size - 16, size - 16)
        .extend({ top: 8, bottom: 8, left: 8, right: 8, background: '#00000000' })
        .png()
        .toBuffer(),
    )
    await save(
      join(dir, 'ic_launcher_round.png'),
      await sharp(icon)
        .composite([{ input: mask, blend: 'dest-in' }])
        .png()
        .toBuffer(),
    )
    await save(join(dir, 'ic_launcher_foreground.png'), await sharp(source).resize(adaptive, adaptive).png().toBuffer())
    await save(join(dir, 'ic_launcher_background.png'), await solid(adaptive, adaptive).png().toBuffer())
  }
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background>
        <inset android:drawable="@mipmap/ic_launcher_background" android:inset="16.7%" />
    </background>
    <foreground>
        <inset android:drawable="@mipmap/ic_launcher_foreground" android:inset="16.7%" />
    </foreground>
</adaptive-icon>`
  for (const name of ['ic_launcher', 'ic_launcher_round']) await save(join(res, `mipmap-anydpi-v26/${name}.xml`), adaptiveXml)
  // Keep the existing portrait, landscape and night resources for every density.
  const sizes = [
    [320, 240],
    [480, 320],
    [800, 480],
    [1280, 720],
    [1600, 960],
    [1920, 1280],
  ]
  for (const night of ['', 'night-']) {
    await save(join(res, `drawable${night ? '-night' : ''}/splash.png`), await splash(320, night ? 240 : 480, 64))
    for (const [index, [width, height]] of sizes.entries()) {
      for (const orientation of ['land', 'port']) {
        const [w, h] = orientation === 'land' ? [width, height] : [height, width]
        await save(join(res, `drawable-${orientation}-${night}${densities[index]}/splash.png`), await splash(w, h, Math.floor(w * 0.2)))
      }
    }
  }
}

async function ios() {
  const assets = join(root, 'ios/App/App/Assets.xcassets')
  await access(assets)
  const iconName = 'AppIcon-512@2x.png'
  await save(join(assets, 'AppIcon.appiconset', iconName), await sharp(source).resize(1024, 1024).flatten({ background }).png().toBuffer())
  const info = { author: 'xcode', version: 1 }
  await save(join(assets, 'AppIcon.appiconset/Contents.json'), JSON.stringify({ images: [{ idiom: 'universal', size: '1024x1024', filename: iconName, platform: 'ios' }], info }, null, 2))
  const { width } = await sharp(source).metadata()
  const image = await splash(2732, 2732, Math.floor(width * 0.2))
  const images = []
  for (const dark of [false, true]) {
    for (const scale of [1, 2, 3]) {
      const filename = `Default@${scale}x~universal~anyany${dark ? '-dark' : ''}.png`
      await save(join(assets, 'Splash.imageset', filename), image)
      images.push({ idiom: 'universal', filename, scale: `${scale}x`, ...(dark ? { appearances: [{ appearance: 'luminosity', value: 'dark' }] } : {}) })
    }
  }
  await save(join(assets, 'Splash.imageset/Contents.json'), JSON.stringify({ images, info }, null, 2))
}

const platform = process.argv[2]
if (platform === 'android') await android()
else if (platform === 'ios') await ios()
else throw new Error('Usage: bun scripts/native-assets.ts android|ios')
console.log(`Generated ${platform} icons and splash screens`)
