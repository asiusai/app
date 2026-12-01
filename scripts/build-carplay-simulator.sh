#!/bin/bash
# Build a separate simulator app with production CarPlay templates and a local device fixture.
set -euo pipefail
app_root="$(cd "$(dirname "$0")/.." && pwd)"
test_root="${CARPLAY_SIMULATOR_OUTPUT:-/tmp/asius-carplay-simulator}"
products="${CARPLAY_SIMULATOR_PRODUCTS:?Set CARPLAY_SIMULATOR_PRODUCTS to the native simulator build products}"
mkdir -p "$test_root/AsiusCarPlayTest.app"
bundle="$test_root/AsiusCarPlayTest.app"
cp "$app_root/native/ios/Bridge/CarPlayController.swift" "$test_root/CarPlayController.swift"
cat >> "$test_root/CarPlayController.swift" <<'SWIFT'

// This extension exists only in the isolated simulator target.
extension CarPlayController {
    func simulatorScenario(_ name: String) {
        guard let controller else { print("SIMULATOR: No CarPlay scene"); return }
        controller.popToRootTemplate(animated: false) { [weak self] _, _ in
            guard let self else { return }
            self.update()
            switch name {
            case "search": self.showSearch()
            case "recent": self.showRecent()
            case "settings": self.showSettings()
            default: break
            }
            print("SIMULATOR SCENE: \(name)")
        }
    }
}
SWIFT
python3 - "$app_root" "$bundle" <<'PY'
import gzip, json, pathlib, plistlib, re, sys
app = pathlib.Path(sys.argv[1]); bundle = pathlib.Path(sys.argv[2])
source = (app/'native/android/androidTest/AutoRoute.kt').read_text()
coordinates = json.loads(re.search(r'COORDINATES = """(.*?)"""', source).group(1))
route = {'geometry': {'type': 'LineString', 'coordinates': coordinates}, 'distance': 4341, 'duration': 704}
(bundle/'route.gz').write_bytes(gzip.compress(json.dumps(route).encode(), mtime=0))
scenes = {
    'UIWindowSceneSessionRoleApplication': [{'UISceneConfigurationName': 'Phone', 'UISceneDelegateClassName': 'AsiusCarPlaySimulator.CarPlaySimulatorPhoneScene'}],
    'CPTemplateApplicationSceneSessionRoleApplication': [{'UISceneConfigurationName': 'CarPlay', 'UISceneClassName': 'CPTemplateApplicationScene', 'UISceneDelegateClassName': 'AsiusCarPlaySimulator.AsiusCarPlaySceneDelegate'}],
    'CPTemplateApplicationDashboardSceneSessionRoleApplication': [{'UISceneConfigurationName': 'Dashboard', 'UISceneClassName': 'CPTemplateApplicationDashboardScene', 'UISceneDelegateClassName': 'AsiusCarPlaySimulator.AsiusCarPlayDashboardDelegate'}]
}
info = {'CFBundleIdentifier': 'ai.asius.carplay.simulator', 'CFBundleName': 'Asius Test', 'CFBundleDisplayName': 'Asius Test',
    'CFBundleExecutable': 'AsiusCarPlayTest', 'CFBundlePackageType': 'APPL', 'CFBundleVersion': '1', 'CFBundleShortVersionString': '1.0',
    'MinimumOSVersion': '17.0', 'LSRequiresIPhoneOS': True, 'UIDeviceFamily': [1, 2], 'UILaunchScreen': {},
    'UIUserInterfaceStyle': 'Dark',
    'UIApplicationSceneManifest': {'UIApplicationSupportsMultipleScenes': True, 'CPSupportsDashboardNavigationScene': True, 'UISceneConfigurations': scenes}}
(bundle/'Info.plist').write_bytes(plistlib.dumps(info))
PY
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
xcrun --sdk iphonesimulator swiftc -swift-version 5 -sdk "$sdk" \
    -target arm64-apple-ios17.0-simulator -module-name AsiusCarPlaySimulator \
    -I "$products" -I "$app_root/native/ios/Sources/CZlib" \
    -framework UIKit -framework MapKit -framework CarPlay -framework CoreBluetooth -framework CoreLocation -framework Security -lz \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$app_root/native/ios/CarPlay.entitlements" \
    "$products/AsiusCore.o" "$products/BigInt.o" \
    "$app_root/native/ios/Simulator/CarPlaySimulatorApp.swift" \
    "$app_root/native/ios/Bridge/AsiusCarPlaySceneDelegate.swift" \
    "$app_root/native/ios/Bridge/CarPlayMapViewController.swift" \
    "$test_root/CarPlayController.swift" \
    -o "$bundle/AsiusCarPlayTest"
# Simulator entitlements belong in the Mach-O section, not the macOS code signature.
codesign --force --sign - "$bundle"
printf 'Simulator app: %s\n' "$bundle"
