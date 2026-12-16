import type { DeviceCapabilities } from './device-methods.ts'

/** UI features the installed program provides. Device features from the VamOS agent are always available. */
export function deviceFeatures(capabilities?: DeviceCapabilities) {
  const methods = new Set(capabilities?.program?.methods ?? [])
  const has = (...names: string[]) => names.every((name) => methods.has(name))
  const live = has('prepareLive', 'startStream')
  const navigation = has('getNavigationState', 'setNavDestination', 'clearNavDestination')
  return {
    /** getCapabilities answered for this device. */
    known: !!capabilities,
    /** A program is installed. Null while unknown. */
    softwareInstalled: capabilities ? !!capabilities.software : null,
    programRunning: !!capabilities?.program,
    programSettings: has('getParams', 'saveParams'),
    parameters: has('getParamCatalog', 'readParamValue', 'writeParamValue'),
    telemetry: has('getMessage'),
    live,
    localVideo: live && has('startLocalVideo', 'renewLocalVideo', 'stopLocalVideo', 'startLocalStream'),
    navigation,
    /** Live or navigation: a driving program. */
    drivingHome: live || navigation,
    /** Program terms and training pages. Service registration is a device feature. */
    onboarding: has('getOnboarding', 'acceptTerms', 'completeTraining', 'resetOnboarding'),
    routeUpload: has('requestRouteUpload', 'getRouteUploadProgress'),
    updates: has('checkSoftwareUpdate', 'downloadSoftwareUpdate', 'installSoftwareUpdate', 'setUpdateBranch'),
  }
}

export type DeviceFeatures = ReturnType<typeof deviceFeatures>

/** The agent lists its methods in getCapabilities (os.methods), a program in program.methods. Unknown until getCapabilities answers. */
export const hasDeviceMethod = (capabilities: DeviceCapabilities | undefined, method: string) => !!capabilities?.os.methods.includes(method) || !!capabilities?.program?.methods.includes(method)
