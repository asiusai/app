import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'ai.asius.app',
  appName: 'Asius',
  webDir: 'dist',
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
  },
  // DeviceSession owns native Bluetooth and GPS. The BLE npm package is web-only.
  includePlugins: ['@capacitor/app', '@capacitor/status-bar', '@capacitor/screen-orientation'],
}

export default config
