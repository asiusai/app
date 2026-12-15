# Asius app

Web, Android, and iOS companion for the [Asius](https://asius.ai) v0 with VamOS.

Use it at [app.asius.ai](https://app.asius.ai), or build it from this repository.
Select **Try a demo** to explore the interface without hardware.

## Features

- **Pairing and control.** Pair over Bluetooth, change device settings, Wi-Fi and access, and open a terminal.
- **Software.** The device ships without software. Install a program from a Git repository with a root `launch.sh`, remove it, and update VamOS.
- **Program features.** The screens below need an installed program that registers their device methods (`getCapabilities`).
- **Navigation.** Search for a destination and send the route to the device.
- **Live video.** Watch device cameras over WebRTC.
- **Recorded routes.** Play back drives, share routes, and inspect CAN data with Cabana.
- **In-car screens.** Android Auto and CarPlay use native sessions.

## How it connects

```mermaid
flowchart LR
  app[Asius app] <-->|Bluetooth| dev[Device]
  app <-->|encrypted messages| api[Asius API]
  dev <-->|encrypted messages| api
  dev -->|encrypted uploads| st[Storage]
  app -->|signed downloads| st
```

- The app and device each have a post-quantum key pair. Pairing over Bluetooth authorizes the app key on the device.
- Away from the car, the app reaches the device through the API relay. Messages are encrypted end to end.
- Devices encrypt recordings before upload by default. The app downloads and decrypts them.
- Bluetooth-only setup needs no Asius services.

The defaults are `https://api.asius.ai` and `https://storage.asius.ai`.
Set the API URL in **Settings > App settings**. Choose the device upload destination during custom server setup. Each device publishes its storage URL to the API.
Hosted services require device registration. Public route links find the owner's storage server through the API.

## Quick start

Install [Bun](https://bun.sh) 1.4.4 and Node.js 24 LTS.

```sh
bun install --frozen-lockfile --minimum-release-age 0
cp .env.example .env.native.local   # then set MAPBOX_WEB_TOKEN
bun run dev
```

Open `http://localhost:4100`. Web Bluetooth needs a supported browser and a secure context, such as HTTPS or localhost.
The development server listens only on `127.0.0.1`. To reach it from another device, publish the same port with Tailscale Serve:
`sudo tailscale serve --bg --https=4100 http://127.0.0.1:4100`. Do not use `--host`; it conflicts with Tailscale Serve on that port.

## Configuration

| Variable | Used by | Purpose |
| --- | --- | --- |
| `MAPBOX_WEB_TOKEN` | Web build | Public Mapbox token. Restrict it to your deployment URLs and development origins. |
| `MAPBOX_APP_TOKEN` | Android and iOS builds | Separate public Mapbox token. Native tokens cannot use URL restrictions. |

Both tokens need only the `styles:read`, `styles:tiles`, and `fonts:read` scopes. The build rejects secret Mapbox tokens.
Keep tokens in `.env.native.local`. Git ignores local configuration files.

## Commands

| Command | Result |
| --- | --- |
| `bun run dev` | Starts the development server on port 4100. |
| `bun run check` | Checks types. |
| `bun run lint` | Runs Biome lint rules. |
| `bun test` | Runs unit tests. |
| `bun run build` | Writes the web app to `dist/`. |
| `bun audit` | Checks dependencies for known advisories. |

Serve `dist/` over HTTPS with the security headers and SPA fallback.
Cloudflare Pages reads `public/_headers` and `public/_redirects`. Configure the same behavior on other hosts.

### Browser checks

`scripts/check-*.mjs` drive the app in Chromium. Most of them need a running development server.

```sh
bunx --no-install playwright install chromium
node scripts/check-app-session.mjs
node scripts/check-route-cabana.mjs
```

`TEST_URL` or `APP_ORIGIN` selects the server, as each script documents.
Playback checks generate synthetic recordings and need FFmpeg.
Live Cabana checks also need an openpilot checkout. See [the Cabana tools](tools/cabana/README.md).

## Native apps

Set `MAPBOX_APP_TOKEN` before native builds.
The `android/` and `ios/` directories are generated and ignored by Git. Edit `native/` and the configuration scripts instead.

**Android** needs JDK 21, Android SDK 36, and build-tools 35.0.0.

```sh
bun run build --mode native
bun run android:sync
cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

**iOS** needs Xcode and the iOS SDK. The Swift core package is in `native/ios/`.

```sh
bun run build --mode native
bun run ios:sync
open ios/App/App.xcodeproj
```

Select your signing team before installation. CarPlay needs Apple's entitlement and matching provisioning.

Release workflows build from the `release` branch and need publisher-owned signing credentials.
This repository does not give access to Asius signing keys or store accounts.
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
| `tools/` | Cabana, relay demo, screenshots, and overlay development |
| `store/` | Store listings and review media |

Dependencies use exact versions and a committed lockfile. The repository builds without the private Asius workspace.
The install hook removes duplicate TypeScript sources from `capnp-ts` and keeps its published JavaScript and declarations.

## Security

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). Do not post keys, pairing secrets, or recordings in public issues.

## License

Asius licenses its original app code under the [MIT License](LICENSE).
[NOTICE.md](NOTICE.md) lists third-party components and assets.
