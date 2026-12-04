import { readFile, rm, writeFile } from 'node:fs/promises'
import { build, parse, type PlistValue } from 'plist'

const infoPath = new URL('../ios/App/App/Info.plist', import.meta.url)
const info = parse(await readFile(infoPath, 'utf8')) as Record<string, PlistValue>
// Physical CarPlay builds require an Apple-approved provisioning profile.
// Keep phone builds available for profiles without the CarPlay entitlement.
const carPlay = process.env.ASIUS_CARPLAY === '1'
info.NSBluetoothAlwaysUsageDescription = 'Use Bluetooth to find, pair with, and control your Asius One'
info.NSCameraUsageDescription = 'Use the camera to scan an Asius pairing code'
info.NSLocalNetworkUsageDescription = 'View live cameras over your Asius device Wi-Fi without internet.'
delete info.NSLocationWhenInUseUsageDescription
delete info.NSLocationAlwaysAndWhenInUseUsageDescription
info.UIBackgroundModes = ['bluetooth-central']
// Encryption supports this application-specific vehicle companion (BIS 5A002.a,
// vehicle-app example). Reassess if general-purpose encryption features are added.
// This declares exempt encryption, not the absence of bundled cryptography.
info.ITSAppUsesNonExemptEncryption = false
delete info.UIMainStoryboardFile
info.UIApplicationSceneManifest = {
  UIApplicationSupportsMultipleScenes: carPlay,
  ...(carPlay ? { CPSupportsDashboardNavigationScene: true } : {}),
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      {
        UISceneConfigurationName: 'Asius',
        UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).AsiusSceneDelegate',
        UISceneStoryboardFile: 'Main',
      },
    ],
    ...(carPlay
      ? {
          CPTemplateApplicationSceneSessionRoleApplication: [
            {
              UISceneClassName: 'CPTemplateApplicationScene',
              UISceneConfigurationName: 'Asius CarPlay',
              UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).AsiusCarPlaySceneDelegate',
            },
          ],
          CPTemplateApplicationDashboardSceneSessionRoleApplication: [
            {
              UISceneClassName: 'CPTemplateApplicationDashboardScene',
              UISceneConfigurationName: 'Asius CarPlay Dashboard',
              UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).AsiusCarPlayDashboardDelegate',
            },
          ],
        }
      : {}),
  },
}
await writeFile(infoPath, build(info))

// Native sources are tracked outside the generated Capacitor project.
const { copyFile, readdir } = await import('node:fs/promises')
const { createHash } = await import('node:crypto')
const bridgeDirectory = new URL('../native/ios/Bridge/', import.meta.url)
const projectPath = new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url)
let project = await readFile(projectPath, 'utf8')
// The generated delegate can override our scene manifest and bypass native plugins.
await copyFile(new URL('../native/ios/AppDelegate.swift', import.meta.url), new URL('../ios/App/App/AppDelegate.swift', import.meta.url))
for (const name of ['BackgroundConnectionPlugin', 'SceneDelegate']) {
  project = project.replace(new RegExp(`^.*\\/\\* ${name}\\.swift(?: in Sources)? \\*\\/.*\\n`, 'gm'), '')
  await rm(new URL(`../ios/App/App/${name}.swift`, import.meta.url), { force: true })
}
const entitlements: Record<string, PlistValue> = { 'com.apple.developer.networking.HotspotConfiguration': true }
if (carPlay) Object.assign(entitlements, parse(await readFile(new URL('../native/ios/CarPlay.entitlements', import.meta.url), 'utf8')))
await writeFile(new URL('../ios/App/App/Asius.entitlements', import.meta.url), build(entitlements))
project = project.replace(/^\s*CODE_SIGN_ENTITLEMENTS = App\/(?:CarPlay|Asius).entitlements;\n/gm, '')
project = project.replace(/(\t+INFOPLIST_FILE = App\/Info\.plist;)/g, '\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/Asius.entitlements;\n$1')
const insert = (anchor: string, value: string) => {
  if (!project.includes(anchor)) throw new Error(`Missing Xcode project anchor: ${anchor}`)
  project = project.replace(anchor, `${value}\n${anchor}`)
}
const privacyName = 'PrivacyInfo.xcprivacy'
await copyFile(new URL('../native/ios/PrivacyInfo.xcprivacy', import.meta.url), new URL(`../ios/App/App/${privacyName}`, import.meta.url))
const privacyReference = createHash('sha256').update(`asius:reference:${privacyName}`).digest('hex').slice(0, 24).toUpperCase()
const privacyBuild = createHash('sha256').update(`asius:build:${privacyName}`).digest('hex').slice(0, 24).toUpperCase()
if (!project.includes(`${privacyReference} /* ${privacyName} */`)) {
  insert('/* End PBXFileReference section */', `\t\t${privacyReference} /* ${privacyName} */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = ${privacyName}; sourceTree = "<group>"; };`)
  insert('/* End PBXBuildFile section */', `\t\t${privacyBuild} /* ${privacyName} in Resources */ = {isa = PBXBuildFile; fileRef = ${privacyReference} /* ${privacyName} */; };`)
  insert('\t\t\t\t504EC3131FED79650016851F /* Info.plist */,', `\t\t\t\t${privacyReference} /* ${privacyName} */,`)
  insert('\t\t\t\t504EC3121FED79650016851F /* LaunchScreen.storyboard in Resources */,', `\t\t\t\t${privacyBuild} /* ${privacyName} in Resources */,`)
}
for (const name of (await readdir(bridgeDirectory)).filter((name) => name.endsWith('.swift')).sort()) {
  await copyFile(new URL(name, bridgeDirectory), new URL(`../ios/App/App/${name}`, import.meta.url))
  const reference = createHash('sha256').update(`asius:reference:${name}`).digest('hex').slice(0, 24).toUpperCase()
  const buildId = createHash('sha256').update(`asius:build:${name}`).digest('hex').slice(0, 24).toUpperCase()
  if (project.includes(`${reference} /* ${name} */`)) continue
  insert('/* End PBXFileReference section */', `\t\t${reference} /* ${name} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${name}; sourceTree = "<group>"; };`)
  insert('/* End PBXBuildFile section */', `\t\t${buildId} /* ${name} in Sources */ = {isa = PBXBuildFile; fileRef = ${reference} /* ${name} */; };`)
  // Match actual list entries, not file definitions.
  insert('\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,', `\t\t\t\t${reference} /* ${name} */,`)
  insert('\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,', `\t\t\t\t${buildId} /* ${name} in Sources */,`)
}
await writeFile(projectPath, project)
const storyboardPath = new URL('../ios/App/App/Base.lproj/Main.storyboard', import.meta.url)
let storyboard = await readFile(storyboardPath, 'utf8')
storyboard = storyboard.replace('customClass="CAPBridgeViewController" customModule="Capacitor"', 'customClass="AsiusBridgeViewController" customModule="App" customModuleProvider="target"')
if (!storyboard.includes('customClass="AsiusBridgeViewController"')) throw new Error('Could not register the native iOS bridge')
await writeFile(storyboardPath, storyboard)
const packagePath = new URL('../ios/App/CapApp-SPM/Package.swift', import.meta.url)
let packageSource = await readFile(packagePath, 'utf8')
if (!packageSource.includes('name: "AsiusCore"')) {
  packageSource = packageSource.replace('    dependencies: [', '    dependencies: [\n        .package(name: "AsiusCore", path: "../../../native/ios"),')
  packageSource = packageSource.replace('            dependencies: [', '            dependencies: [\n                .product(name: "AsiusCore", package: "AsiusCore"),')
}
await writeFile(packagePath, packageSource)
