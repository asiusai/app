import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const apk = process.argv[2]
if (!apk) throw new Error('Supply the release APK path')
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
if (!sdk) throw new Error('Set ANDROID_HOME to the Android SDK directory')
const buildTools = join(sdk, 'build-tools', '35.0.0')
const run = async (tool: string, args: string[]) => {
  const result = Bun.spawn([join(buildTools, tool), ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(result.stdout).text(), new Response(result.stderr).text(), result.exited])
  if (code !== 0) throw new Error(`${tool} failed: ${stderr.trim()}`)
  return stdout
}
await run('apksigner', ['verify', apk])
const badging = await run('aapt', ['dump', 'badging', apk])
if (!badging.includes("package: name='ai.asius.app'")) throw new Error('Unexpected Android package')
if (/^application-debuggable\b/m.test(badging)) throw new Error('Release APK must not allow debugging')
const abi = process.argv[3]
if (abi && badging.match(/^native-code: (.+)$/m)?.[1].trim() !== `'${abi}'`) throw new Error(`Expected only ${abi} native libraries`)
const entries = await run('aapt', ['list', apk])
if (/^assets\/public\/demo-.*\.(mp4|zst)$/m.test(entries)) throw new Error('Native APK must fetch demo media from the web app')
for (const permission of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_CONNECTED_DEVICE', 'POST_NOTIFICATIONS']) {
  if (!badging.includes(`uses-permission: name='android.permission.${permission}'`)) throw new Error(`Connection notification permission missing: ${permission}`)
}
if (!badging.includes("sdkVersion:'33'")) throw new Error('Expected Android minSdkVersion 33 (Android 13+)')
for (const forbidden of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION']) {
  if (badging.includes(`android.permission.${forbidden}`)) throw new Error(`Unexpected location permission in release APK: ${forbidden}`)
}
for (const [variable, attribute] of [
  ['VERSION_CODE', 'versionCode'],
  ['VERSION_NAME', 'versionName'],
] as const) {
  const expected = process.env[variable]
  if (expected && !badging.includes(`${attribute}='${expected}'`)) throw new Error(`Unexpected ${attribute}`)
}
const manifest = await run('aapt', ['dump', 'xmltree', apk, 'AndroidManifest.xml'])
for (const declaration of ['AsiusCarAppService', 'androidx.car.app.CarAppService', 'androidx.car.app.category.NAVIGATION', 'androidx.car.app.category.FEATURE_CLUSTER', 'androidx.car.app.action.NAVIGATE', 'com.google.android.gms.car.application']) {
  if (!manifest.includes(declaration)) throw new Error(`Android Auto declaration missing: ${declaration}`)
}
// Release resource optimization shortens file paths. Resolve the compiled resource.
const resources = await run('aapt', ['dump', '--values', 'resources', apk])
const descriptor = resources.match(/^[ \t]*resource (0x[0-9a-f]+) ai\.asius\.app:xml\/automotive_app_desc:[^\n]*\n[ \t]*\(string8?\) "([^"]+)"/m)
if (!descriptor) throw new Error('Android Auto descriptor resource is missing')
const automotive = await run('aapt', ['dump', 'xmltree', apk, descriptor[2]])
if (!automotive.includes('"template"')) throw new Error('Android Auto template support is missing')
// R8 must keep Capacitor's annotation types. Otherwise it folds the plugin permission lookups to
// "no permissions", and Bluetooth and Wi-Fi permission requests silently do nothing.
const dex = await Promise.all(
  entries
    .split('\n')
    .filter((entry) => /^classes\d*\.dex$/.test(entry))
    .map(async (entry) => {
      const directory = await mkdtemp(join(tmpdir(), 'asius-dex-'))
      try {
        const extract = Bun.spawn(['unzip', '-o', '-q', apk, entry, '-d', directory], { stderr: 'pipe' })
        if ((await extract.exited) !== 0) throw new Error(`Could not extract ${entry}`)
        return await run('dexdump', ['-d', join(directory, entry)])
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }),
)
if (!dex.some((code) => code.includes('Lcom/getcapacitor/annotation/CapacitorPlugin;.permissions:()'))) throw new Error('R8 removed Capacitor plugin permission lookups')
if (!dex.some((code) => code.includes('Lorg/jni_zero/JniZero;'))) throw new Error('R8 removed org.jni_zero.JniZero required by WebRTC JNI_OnLoad')
console.log('Verified signed, non-debuggable release APK with connection notification permissions, Capacitor plugin permissions, WebRTC JNI Zero bridge, Android Auto and cluster declarations.')
