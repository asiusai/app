import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { publicMapboxToken } from './mapbox-token.ts'

// Native SDK credentials are public read tokens. Never include a secret sk token.
const nativeMapToken = publicMapboxToken('app')
await writeFile(new URL('../android/app/src/main/res/values/mapbox_access_token.xml', import.meta.url), `<resources><string name="mapbox_access_token" translatable="false">${nativeMapToken}</string></resources>\n`)

const versionCodeSource = process.env.ANDROID_VERSION_CODE
const versionName = process.env.ANDROID_VERSION_NAME

if ((versionCodeSource === undefined) !== (versionName === undefined)) {
  throw new Error('ANDROID_VERSION_CODE and ANDROID_VERSION_NAME must be set together')
}

if (versionCodeSource !== undefined && versionName !== undefined) {
  const versionCode = Number(versionCodeSource)

  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
    throw new Error('ANDROID_VERSION_CODE must be an integer from 1 through 2100000000')
  }

  if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,99}$/.test(versionName)) {
    throw new Error('ANDROID_VERSION_NAME must be 1-100 filename-safe characters')
  }

  const buildGradlePath = new URL('../android/app/build.gradle', import.meta.url)
  let buildGradle = await readFile(buildGradlePath, 'utf8')

  if (!/^\s*versionCode\s+\d+\s*$/m.test(buildGradle)) {
    throw new Error('Android versionCode setting is missing')
  }
  if (!/^\s*versionName\s+"[^"]*"\s*$/m.test(buildGradle)) {
    throw new Error('Android versionName setting is missing')
  }

  buildGradle = buildGradle.replace(/^(\s*versionCode\s+)\d+(\s*)$/m, `$1${versionCode}$2`)
  buildGradle = buildGradle.replace(/^(\s*versionName\s+)"[^"]*"(\s*)$/m, `$1"${versionName}"$2`)
  await writeFile(buildGradlePath, buildGradle)
}

const variablesPath = new URL('../android/variables.gradle', import.meta.url)
let variables = await readFile(variablesPath, 'utf8')
if (!/^\s*minSdkVersion\s*=\s*\d+\s*$/m.test(variables)) throw new Error('Android minSdkVersion setting is missing')
variables = variables.replace(/^(\s*minSdkVersion\s*=\s*)\d+(\s*)$/m, '$133$2')
await writeFile(variablesPath, variables)

const stringsPath = new URL('../android/app/src/main/res/values/strings.xml', import.meta.url)
const stringsSource = await readFile(stringsPath, 'utf8')
const labels = ['app_name', 'title_activity_main']
let updatedStrings = stringsSource

for (const label of labels) {
  const pattern = new RegExp(`(<string name="${label}">)[^<]*(</string>)`)
  if (!pattern.test(updatedStrings)) throw new Error(`Android string ${label} is missing`)
  updatedStrings = updatedStrings.replace(pattern, '$1Asius$2')
}

await writeFile(stringsPath, updatedStrings)

const manifestPath = new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url)
let manifest = await readFile(manifestPath, 'utf8')

const javaDirectory = new URL('../android/app/src/main/java/ai/asius/app/', import.meta.url)
await mkdir(javaDirectory, { recursive: true })
// Remove generated collectors that no longer have a native source.
for (const file of ['BackgroundConnectionPlugin.java', 'PhoneLocation.java', 'core/PhoneGpsFix.kt', 'core/NavigationProxy.kt']) {
  await rm(new URL(file, javaDirectory), { force: true })
}
for (const file of ['PhoneGpsFixTest.kt', 'NavigationProxyTest.kt']) {
  await rm(new URL(`../android/app/src/test/java/ai/asius/app/core/${file}`, import.meta.url), { force: true })
}
for (const file of ['MainActivity.java', 'BackgroundConnectionService.java', 'AppearancePlugin.java', 'DeviceSessionPlugin.kt', 'LocalVideoWifiPlugin.kt']) {
  await copyFile(new URL(`../native/android/${file}`, import.meta.url), new URL(file, javaDirectory))
}
await cp(new URL('../native/android/core/', import.meta.url), new URL('core/', javaDirectory), { recursive: true })
await cp(new URL('../native/android/car/', import.meta.url), new URL('car/', javaDirectory), { recursive: true })
await cp(new URL('../native/android/res/', import.meta.url), new URL('../android/app/src/main/res/', import.meta.url), { recursive: true })
await mkdir(new URL('../android/app/src/test/java/ai/asius/app/core/', import.meta.url), { recursive: true })
await cp(new URL('../native/android/test/', import.meta.url), new URL('../android/app/src/test/java/ai/asius/app/core/', import.meta.url), { recursive: true })
await mkdir(new URL('../android/app/src/androidTest/java/ai/asius/app/car/', import.meta.url), { recursive: true })
await cp(new URL('../native/android/androidTest/', import.meta.url), new URL('../android/app/src/androidTest/java/ai/asius/app/car/', import.meta.url), { recursive: true })
await cp(new URL('../native/android/fixtures/', import.meta.url), new URL('../android/app/src/test/resources/', import.meta.url), { recursive: true })
if (!manifest.includes('android:host="app.asius.ai"')) {
  manifest = manifest.replace(
    /<category android:name="android\.intent\.category\.LAUNCHER"\s*\/>\s*<\/intent-filter>/,
    `<category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="app.asius.ai" android:pathPrefix="/pair" />
            </intent-filter>
            <intent-filter>
                <action android:name="androidx.car.app.action.NAVIGATE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:scheme="geo" />
            </intent-filter>`,
  )
}
if (!manifest.includes('androidx.car.app.action.NAVIGATE')) {
  manifest = manifest.replace(
    /<data android:scheme="https" android:host="app\.asius\.ai" android:pathPrefix="\/pair" \/>\s*<\/intent-filter>/,
    `<data android:scheme="https" android:host="app.asius.ai" android:pathPrefix="/pair" />
            </intent-filter>
            <intent-filter>
                <action android:name="androidx.car.app.action.NAVIGATE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:scheme="geo" />
            </intent-filter>`,
  )
}
manifest = manifest.replace(/\s*<service\b(?=[^>]*android:name="\.BackgroundConnectionService")[^>]*\/>/g, '')
manifest = manifest.replace('</application>', '<service android:name=".BackgroundConnectionService" android:exported="false" android:foregroundServiceType="connectedDevice" android:stopWithTask="true" /></application>')
if (!manifest.includes('android:name=".car.AsiusCarAppService"')) {
  manifest = manifest.replace(
    '</application>',
    `
    <meta-data android:name="com.google.android.gms.car.application" android:resource="@xml/automotive_app_desc" />
    <meta-data android:name="androidx.car.app.minCarApiLevel" android:value="7" />
    <service android:name=".car.AsiusCarAppService" android:exported="true">
      <intent-filter>
        <action android:name="androidx.car.app.CarAppService" />
        <category android:name="androidx.car.app.category.NAVIGATION" />
      </intent-filter>
    </service>
    </application>`,
  )
}
if (!manifest.includes('androidx.car.app.category.FEATURE_CLUSTER')) {
  manifest = manifest.replace(
    /<category android:name="androidx\.car\.app\.category\.NAVIGATION"\s*\/>/,
    '<category android:name="androidx.car.app.category.NAVIGATION"/>\n        <category android:name="androidx.car.app.category.FEATURE_CLUSTER"/>',
  )
}
if (!manifest.includes('androidx.car.app.theme')) {
  manifest = manifest.replace('<service android:name=".car.AsiusCarAppService"', '<meta-data android:name="androidx.car.app.theme" android:resource="@style/AsiusCarTheme" />\n    <service android:name=".car.AsiusCarAppService"')
}
const drawableDirectory = new URL('../android/app/src/main/res/drawable/', import.meta.url)
await mkdir(drawableDirectory, { recursive: true })
await copyFile(new URL('../native/android/ic_stat_asius.xml', import.meta.url), new URL('ic_stat_asius.xml', drawableDirectory))
const gradlePath = new URL('../android/app/build.gradle', import.meta.url)
let gradle = await readFile(gradlePath, 'utf8')
gradle = gradle.replace(/^\s*implementation ["']com\.google\.android\.gms:play-services-location:[^"']+["']\s*$/gm, '')
await copyFile(new URL('../native/android/release-signing.gradle', import.meta.url), new URL('../android/app/release-signing.gradle', import.meta.url))
if (!gradle.includes("apply from: 'release-signing.gradle'")) gradle += "\napply from: 'release-signing.gradle'\n"
await copyFile(new URL('../native/android/release-build.gradle', import.meta.url), new URL('../android/app/release-build.gradle', import.meta.url))
await copyFile(new URL('../native/android/proguard-rules.pro', import.meta.url), new URL('../android/app/asius-proguard-rules.pro', import.meta.url))
if (!gradle.includes("apply from: 'release-build.gradle'")) gradle += "\napply from: 'release-build.gradle'\n"
const rootGradlePath = new URL('../android/build.gradle', import.meta.url)
let rootGradle = await readFile(rootGradlePath, 'utf8')
if (!rootGradle.includes('org.jetbrains.kotlin:kotlin-gradle-plugin:')) {
  rootGradle = rootGradle.replace('dependencies {', 'dependencies {\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20"')
  await writeFile(rootGradlePath, rootGradle)
}
if (!rootGradle.includes('https://api.mapbox.com/downloads/v2/releases/maven')) {
  rootGradle = rootGradle.replace(/allprojects\s*\{\s*repositories\s*\{/, '$&\n        maven { url "https://api.mapbox.com/downloads/v2/releases/maven" }')
  await writeFile(rootGradlePath, rootGradle)
}
if (!gradle.includes("apply plugin: 'org.jetbrains.kotlin.android'")) {
  gradle = gradle.replace("apply plugin: 'com.android.application'", "apply plugin: 'com.android.application'\napply plugin: 'org.jetbrains.kotlin.android'")
}
for (const dependency of [
  'implementation "org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0"',
  'implementation "androidx.car.app:app:1.7.0"',
  'implementation "androidx.car.app:app-projected:1.7.0"',
  'implementation "com.mapbox.maps:android-ndk27:11.32.0"',
  'implementation "com.squareup.okhttp3:okhttp:4.12.0"',
  'implementation "org.bouncycastle:bcprov-jdk18on:1.83"',
  // Android Auto live video. 150.7871.09 (2026-11-26); its AAR ships no R8 rules (see proguard-rules.pro).
  'implementation "io.github.webrtc-sdk:android:150.7871.09"',
  'testImplementation "org.json:json:20240303"',
  'androidTestImplementation "androidx.car.app:app-testing:1.7.0"',
])
  if (!gradle.includes(dependency)) gradle = gradle.replace('dependencies {', `dependencies {\n    ${dependency}`)
await writeFile(gradlePath, gradle)

if (!manifest.includes('xmlns:tools=')) {
  const manifestTag = '<manifest xmlns:android="http://schemas.android.com/apk/res/android"'
  if (!manifest.includes(manifestTag)) throw new Error('Android manifest tag is missing')
  manifest = manifest.replace(manifestTag, `${manifestTag}\n    xmlns:tools="http://schemas.android.com/tools"`)
}

if (!/android:allowBackup="(?:true|false)"/.test(manifest)) throw new Error('Android allowBackup setting is missing')
manifest = manifest.replace(/android:allowBackup="(?:true|false)"/, 'android:allowBackup="false"')

const permissionMarker = '    <!-- Permissions -->'
if (!manifest.includes(permissionMarker)) throw new Error('Android permissions marker is missing')

const permissions = `${permissionMarker}

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="androidx.car.app.NAVIGATION_TEMPLATES" />
    <uses-permission android:name="androidx.car.app.ACCESS_SURFACE" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
    <uses-permission android:name="android.permission.NEARBY_WIFI_DEVICES" android:usesPermissionFlags="neverForLocation" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera.any" android:required="false" />
    <!-- Pairing uses the companion device picker, which can reset a stale bond. -->
    <uses-feature android:name="android.software.companion_device_setup" android:required="false" />

    <!-- BLE scans discover Asius devices only, never location (Android 13+, API 33+). -->
    <uses-permission
        android:name="android.permission.BLUETOOTH_SCAN"
        android:usesPermissionFlags="neverForLocation" />`

const permissionsSection = / {4}<!-- Permissions -->[\s\S]*\n<\/manifest>\s*$/
if (!permissionsSection.test(manifest)) throw new Error('Android permissions section is malformed')
manifest = manifest.replace(permissionsSection, `${permissions}\n</manifest>\n`)
await writeFile(manifestPath, manifest)
