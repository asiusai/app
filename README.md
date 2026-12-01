# Asius app

Web, Android, and iOS companion for Asius and compatible openpilot devices.

Use [app.asius.ai](https://app.asius.ai), or build the app from this repository.
Select **Try a demo** to explore the interface without hardware.

The app supports Bluetooth pairing, device settings, navigation, live video, recorded routes, and CAN inspection with Cabana.
Android Auto and CarPlay use native sessions. Recording playback, maps, and controls share the React interface.

## Run locally

Install [Bun](https://bun.sh) 1.4.4 and Node.js 24 LTS.

```sh
bun install --frozen-lockfile --minimum-release-age 0
cp .env.example .env.native.local
```

Set `MAPBOX_WEB_TOKEN` in `.env.native.local` to your public Mapbox token, then start the app:

```sh
bun run dev
```

Open `http://localhost:4100`. Web Bluetooth requires a supported browser and a secure context, such as HTTPS or localhost.
The development server listens locally. Use `bun run dev --host` when you need access from another device.

Map tokens need `styles:read`, `styles:tiles`, and `fonts:read` permissions.
Restrict web tokens to your deployment URLs and development origins. Native tokens cannot use URL restrictions.
The build rejects secret Mapbox tokens. Local configuration files are ignored by Git.

## Services

The defaults are `https://api.asius.ai` and `https://storage.asius.ai`.
Choose custom API and storage origins in **Settings > App settings > Servers**.
Configure matching `ApiHost` and `StorageHost` values on the device.
Hosted services require device registration. Bluetooth-only setup is also available.

The API handles registration, relay connections, navigation, and live-video credentials.
Storage holds recordings and device-signed app access lists. Devices encrypt recordings by default.
Public route links resolve the owner's storage server through the API.

## Validate and build

```sh
bun run check
bun run lint
bun test
bun run build
bun audit
```

The web build writes `dist/`. Serve it over HTTPS with the included security headers and SPA fallback.
Cloudflare Pages reads `public/_headers` and `public/_redirects`. Configure equivalent behavior on other hosts.

Browser checks live in `scripts/check-*.mjs`. Most expect a running development server.
Install Chromium with `bunx --no-install playwright install chromium`, then run:

```sh
node scripts/check-app-session.mjs
node scripts/check-route-cabana.mjs
```

`TEST_URL` or `APP_ORIGIN` selects the server, as documented in each script.
Playback checks generate synthetic recordings and require FFmpeg.
Live Cabana integration also requires an openpilot checkout; see [the Cabana tools](tools/cabana/README.md).

## Native development

Set `MAPBOX_APP_TOKEN` in `.env.native.local` before native builds.
Generated `android/` and `ios/` directories are ignored. Edit `native/` and the configuration scripts instead.

Android requires JDK 21, Android SDK 36, and build-tools 35.0.0:

```sh
bun run build --mode native
bun run android:sync
cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

iOS requires Xcode and the iOS SDK:

```sh
bun run build --mode native
bun run ios:sync
open ios/App/App.xcodeproj
```

Select your signing team before installation. CarPlay requires Apple's entitlement and compatible provisioning.
The Swift core package is in `native/ios/`.

Release workflows build from the `release` branch and require publisher-owned signing credentials.
Publishing the repository does not grant access to Asius signing keys or store accounts.
See [App Store releases](store/app-store/README.md) for the iOS workflow.

## Source layout

| Directory | Purpose |
| --- | --- |
| `src/` | React interface, browser sessions, route playback, and shared protocol types |
| `src/core/` | Shared app client and native bridge interfaces |
| `src/device/` | Browser device transports and cryptography |
| `src/storage/` | Recording access, verification, and encryption |
| `native/android/` | Kotlin sessions, Bluetooth, secure storage, and Android Auto |
| `native/ios/` | Swift sessions, Bluetooth, Keychain, and CarPlay |
| `scripts/` | Platform generation, release automation, and browser checks |
| `tools/` | Screenshots, DBC export, and overlay development |
| `store/` | Store listings and review media |

Dependency versions and lockfiles are pinned. The repository builds independently of the private Asius workspace.
The install hook removes duplicate TypeScript sources from `capnp-ts`, retaining its published JavaScript and declarations.
Third-party source and asset notices are listed in [NOTICE.md](NOTICE.md).

## License

Asius licenses its original app code under the [MIT License](LICENSE). See [third-party notices](NOTICE.md) for bundled components and assets.
