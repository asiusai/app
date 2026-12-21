import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, parse, type PlistValue } from 'plist'

const args = new Set(process.argv.slice(2))
const buildOnly = args.has('--build-only')
const skipWeb = args.has('--no-web')
const skipLaunch = args.has('--no-launch')
const release = args.has('--release')

const appRoot = resolve(import.meta.dir, '..')
const outDir = join(appRoot, 'ios-xtool')
const sourcesDir = join(outDir, 'Sources', 'AsiusApp')
const iosAppDir = join(appRoot, 'ios', 'App', 'App')
const capSpmDir = join(appRoot, 'ios', 'App', 'CapApp-SPM')
const nativeIosDir = join(appRoot, 'native', 'ios')
const signingDir = join(homedir(), '.config', 'asius', 'ios-signing')
const devProfile = join(signingDir, 'Asius-Dev.mobileprovision')
const devCert = join(signingDir, 'dev-cert.pem')
const devKey = join(signingDir, 'dev-key.pem')

const swiftlyBin = join(homedir(), '.local', 'share', 'swiftly', 'bin')
const localBin = join(homedir(), '.local', 'bin')
const zsignPath = join(localBin, 'zsign')
const hasCustomSigning = existsSync(devProfile) && existsSync(devCert) && existsSync(devKey) && existsSync(zsignPath)

const env: NodeJS.ProcessEnv = {
  ...process.env,
  ...(hasCustomSigning ? { ASIUS_CARPLAY: '1' } : {}),
  PATH: `${swiftlyBin}:${localBin}:${process.env.PATH ?? ''}`,
}

function run(cmd: string, cmdArgs: string[], cwd = appRoot) {
  const res = spawnSync(cmd, cmdArgs, { cwd, env, stdio: 'inherit' })
  if (res.status !== 0) process.exit(res.status ?? 1)
}

function readOutput(cmd: string, cmdArgs: string[], cwd = appRoot): string {
  const res = spawnSync(cmd, cmdArgs, { cwd, env, encoding: 'utf8' })
  return res.status === 0 ? res.stdout.trim() : ''
}

if (!env.MAPBOX_APP_TOKEN) {
  const token = readOutput('gh', ['api', 'repos/asiusai/app/actions/variables/MAPBOX_APP_TOKEN', '--jq', '.value'])
  if (token) env.MAPBOX_APP_TOKEN = token
}

if (!skipWeb) {
  run('bun', ['run', 'build', '--mode', 'native'])
  run('bun', ['run', 'ios:sync'])
} else {
  run('bun', ['run', 'scripts/configure-ios.ts'])
}

// Keep .build and xtool/.xtool-tmp across runs for fast incremental builds (~5-12 s).
await rm(sourcesDir, { recursive: true, force: true })
await mkdir(sourcesDir, { recursive: true })
await copyFile(join(nativeIosDir, 'AppDelegate.swift'), join(sourcesDir, 'AppDelegate.swift'))
for (const name of (await readdir(join(nativeIosDir, 'Bridge'))).filter((file) => file.endsWith('.swift')).sort()) {
  await copyFile(join(nativeIosDir, 'Bridge', name), join(sourcesDir, name))
}

// Strip storyboard keys and bind scene delegates to the SwiftPM AsiusApp module.
const info = parse(await readFile(join(iosAppDir, 'Info.plist'), 'utf8')) as Record<string, PlistValue>
const manifest = info.UIApplicationSceneManifest as { UISceneConfigurations?: Record<string, Record<string, PlistValue>[]> } | undefined
for (const configs of Object.values(manifest?.UISceneConfigurations ?? {})) {
  for (const config of configs) {
    delete config.UISceneStoryboardFile
    if (typeof config.UISceneDelegateClassName === 'string') {
      config.UISceneDelegateClassName = config.UISceneDelegateClassName.replace('$(PRODUCT_MODULE_NAME)', 'AsiusApp')
    }
  }
}
for (const key of ['CFBundleExecutable', 'CFBundleIdentifier', 'CFBundleName', 'CFBundleInfoDictionaryVersion', 'CFBundlePackageType', 'CFBundleDevelopmentRegion']) {
  delete info[key]
}
const pkg = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8')) as { version: string }
info.CFBundleDisplayName = 'Asius'
info.CFBundleShortVersionString = pkg.version
info.CFBundleVersion = '1'
await writeFile(join(outDir, 'Info.plist'), build(info))

for (const name of ['capacitor.config.json', 'config.xml', 'PrivacyInfo.xcprivacy']) {
  await copyFile(join(iosAppDir, name), join(outDir, name))
}
await rm(join(outDir, 'public'), { recursive: true, force: true })
await cp(join(iosAppDir, 'public'), join(outDir, 'public'), { recursive: true })

const iconSetDir = join(iosAppDir, 'Assets.xcassets', 'AppIcon.appiconset')
const iconFile = (await readdir(iconSetDir)).find((name) => name.endsWith('.png'))
if (!iconFile) throw new Error(`No PNG app icon found in ${iconSetDir}`)
await copyFile(join(iconSetDir, iconFile), join(outDir, 'AppIcon.png'))

// Mirror CapApp-SPM dependencies with resolved absolute paths.
const capSpm = await readFile(join(capSpmDir, 'Package.swift'), 'utf8')
const depLines: string[] = []
for (const match of capSpm.matchAll(/\.package\(([^)]+)\)/g)) {
  let inner = match[1]
  const pathMatch = inner.match(/path:\s*"([^"]+)"/)
  if (pathMatch) inner = inner.replace(pathMatch[1], resolve(capSpmDir, pathMatch[1]))
  depLines.push(`        .package(${inner})`)
}
const packageSwift = `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "AsiusApp",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "AsiusApp", targets: ["AsiusApp"])
    ],
    dependencies: [
${depLines.join(',\n')}
    ],
    targets: [
        .target(
            name: "AsiusApp",
            dependencies: [
                .product(name: "AsiusCore", package: "AsiusCore"),
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "CapacitorApp", package: "CapacitorApp"),
                .product(name: "CapacitorStatusBar", package: "CapacitorStatusBar"),
                .product(name: "CapacitorScreenOrientation", package: "CapacitorScreenOrientation")
            ]
        )
    ]
)
`
await writeFile(join(outDir, 'Package.swift'), packageSwift)

// Note: xtool 2.0-beta overwrites non-mapped capabilities on its XTL-* App ID, so omit HotspotConfiguration here.
const xtoolYml = `version: 1
bundleID: ai.asius.app
infoPath: Info.plist
iconPath: AppIcon.png
resources:
  - public
  - capacitor.config.json
  - config.xml
  - PrivacyInfo.xcprivacy
`
await writeFile(join(outDir, 'xtool.yml'), xtoolYml)

const tunnelUp = () => spawnSync('curl', ['-fsS', 'http://127.0.0.1:49151/'], { env, stdio: 'ignore' }).status === 0

if (!buildOnly && tunnelUp()) {
  spawnSync('uvx', ['--from', 'pymobiledevice3', 'pymobiledevice3', 'developer', 'dvt', 'pkill', 'AsiusApp', '--tunnel', ''], { env, stdio: 'ignore' })
}

if (hasCustomSigning) {
  run('xtool', ['dev', 'build', ...(release ? ['-c', 'release'] : [])], outDir)
  const appBundle = join(outDir, 'xtool', 'AsiusApp.app')
  run(zsignPath, ['-f', '-k', devKey, '-c', devCert, '-m', devProfile, '-b', 'ai.asius.app', appBundle], outDir)
  if (!buildOnly) {
    run('uvx', ['--from', 'pymobiledevice3', 'pymobiledevice3', 'apps', 'install', '--developer', appBundle], outDir)
    if (!skipLaunch) {
      if (tunnelUp()) {
        run('uvx', ['--from', 'pymobiledevice3', 'pymobiledevice3', 'developer', 'dvt', 'launch', 'ai.asius.app', '--tunnel', ''])
      } else {
        console.log('Installed ai.asius.app. Start `sudo uvx --from pymobiledevice3 pymobiledevice3 remote tunneld` to launch and screenshot from Linux.')
      }
    }
  }
} else {
  const xtoolArgs = ['dev', buildOnly ? 'build' : 'run', ...(release ? ['-c', 'release'] : [])]
  run('xtool', xtoolArgs, outDir)

  if (!buildOnly && !skipLaunch) {
    if (tunnelUp()) {
      const ids = readOutput('xtool', ['ds', 'identifiers', 'list'])
      const match = ids.match(/identifier:\s*(XTL-[A-Z0-9]+\.ai\.asius\.app)/)
      const bundleId = match?.[1]
      if (bundleId) {
        run('uvx', ['--from', 'pymobiledevice3', 'pymobiledevice3', 'developer', 'dvt', 'launch', bundleId, '--tunnel', ''])
      }
    } else {
      console.log('Installed. Start `sudo uvx --from pymobiledevice3 pymobiledevice3 remote tunneld` to launch and screenshot from Linux.')
    }
  }
}
