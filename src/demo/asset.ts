import { Capacitor } from '@capacitor/core'

// Web deployments include the demo recording. Native packages fetch the same files.
export const demoAssetUrl = (path: string) => (Capacitor.isNativePlatform() ? new URL(path, 'https://app.asius.ai').href : path)
