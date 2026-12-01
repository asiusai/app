# Google Play listing

## Short description

Pair with your Asius device to monitor drives, view video, and manage settings.

## Full description

Asius is the companion app for Asius driving devices. Pair securely over Bluetooth and keep your device within reach from your phone.

With Asius you can:

- See device status, connectivity, and storage
- View live road and driver camera video
- Browse recorded routes and driving statistics
- Manage driving preferences, Wi-Fi, software updates, and authorized access
- Pair additional apps and use developer tools when needed

A compatible Asius device is required for real device features. Phone and Android Auto demos work without a device or account.
Availability of live and remote features depends on the device connection and network.

Asius helps you configure and monitor your device; it does not replace attentive driving. Always follow local laws and remain responsible for control of the vehicle.

## Assets

- App icon: `app-icon-512.png`
- Feature graphic: `feature-graphic-1024x500.png`

## Review information

Support email: `contact@asius.ai`.
Privacy policy: <https://asius.ai/privacy-policy>.
Data deletion: <https://asius.ai/data-deletion>.

The app uses cryptographic device pairing. It does not use an email/password account.
Select **Try a demo** on the welcome screen to inspect the phone interface without hardware.
The demo includes device controls, navigation, camera footage, live CAN, recordings, and a simulated terminal.
It does not establish a real Bluetooth connection.
Real device controls and Bluetooth background connections require a paired compatible device.

### App access instructions

Use these instructions in Play Console's Sign in details after uploading the updated build:

1. No username, password, account, QR code, or Asius hardware is required for either demo.
2. On the phone welcome screen, select **Try a demo** for status, camera footage, recordings, and simulated controls.
3. Open Asius in Android Auto. On a new installation, select **Try a demo** directly on the car screen.
4. With a saved device, open Android Auto **Settings > Try a demo** while parked.
5. Select Search. Choose a recent destination, such as **Seaplane Harbour**, or search for another destination.
6. Navigation starts immediately, with a moving position, turn instructions, arrival estimates, and simulated speed.
7. Use **Settings > Use km/h** to change units. Use **End route** to stop navigation.
8. If notifications are disabled, select **Settings > Enable navigation notifications** while safely parked and grant permission on the phone.
9. Select **Settings > Exit demo** while parked to return to the selected device.

Both demos use normal destination search and driving routes. Their simulated position starts in Tallinn and follows the selected route.
Internet is required for search, routes, demo videos and logs, and uncached map tiles.
On the phone, open **Settings > Developer > Parameters**, search **DemoIgnition**, switch it off, and save.
This enables parked operations: software updates, SSH settings, terminal initialization, lighting, and resetting terms and training.
Turn **DemoIgnition** on to resume simulated driving. Device state persists while switching screens and reconnecting within the app session.
The demo simulates hardware, network configuration, software installation, terminal commands, and recording uploads locally.
It never controls a physical device or uploads demo recordings to hosted storage.
Both demos are available to every user. Android Auto also supports the host's `AUTO_DRIVE` review command.
Phone setup actions are restricted by Android Auto to parked use and include safe phone-use instructions.

## Foreground-service declaration text

These descriptions match the current implementation. Submission requires the demonstration video and Play Console review.

### Connected device

Asius maintains a user-authorized Bluetooth connection to a paired driving device after the user opens the app.
The connection carries device status and commands while the phone app is hidden or the screen is locked.
Interrupting this connection prevents timely status updates and requests between the phone and the device.
An ongoing notification identifies the connection and provides a Disconnect action.
The session stops when the user disconnects, removes the phone task, or remains without authorized Bluetooth for one minute.
It does not start at boot or restart after process termination.

Show these steps in the demonstration video:

1. Open Asius and pair with a physical device through the app, including the system confirmation.
2. Show the connected state and use a device control.
3. Hide the app and show the ongoing device-connection notification.
4. Return to the app and confirm that device status and controls remain available.
5. Select Disconnect in the notification and show that the session stops.

Review video: <https://www.youtube.com/watch?v=QnctXgy-pEM> (unlisted).
The recording uses Android build 2031002202, a physical Bluetooth adapter, and a real Dragon device.
