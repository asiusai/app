import type { DeviceCapabilities } from './device-methods.ts'

/** UI features the installed program provides. Device features from the VamOS agent are always available. */
export function deviceFeatures(capabilities?: DeviceCapabilities) {
  const methods = new Set(capabilities?.program?.methods ?? [])
  const has = (...names: string[]) => names.every((name) => methods.has(name))
  const live = has('prepareLive', 'startStream')
  const navigation = has('getNavigationState', 'setNavDestination', 'clearNavDestination')
  const programSettings = has('getParams', 'saveParams')
  const parameters = has('getParamCatalog', 'readParamValue', 'writeParamValue')
  const telemetry = has('getMessage')
  const updates = has('checkSoftwareUpdate', 'downloadSoftwareUpdate', 'installSoftwareUpdate', 'setUpdateBranch')
  // Keep Home and Settings driving UI visible while offline, connecting, or starting installed software.
  // Hide them only when no software is installed or when a running program explicitly omits those methods.
  const assumeDriving = !capabilities || (!!capabilities.software && !capabilities.program)
  return {
    /** getCapabilities answered for this device. */
    known: !!capabilities,
    /** The write role: settings, software, access, terminal. Assumed until getCapabilities answers. Read apps see Live, recordings, and navigation. */
    write: !capabilities || capabilities.role === 'write',
    /** A program is installed. Null while unknown. */
    softwareInstalled: capabilities ? !!capabilities.software : null,
    programRunning: !!capabilities?.program,
    programSettings,
    parameters,
    telemetry,
    live,
    localVideo: live && has('startLocalVideo', 'renewLocalVideo', 'stopLocalVideo', 'startLocalStream'),
    navigation,
    /** Live or navigation: a driving program. */
    drivingHome: live || navigation,
    /** Program terms and training pages. Service registration is a device feature. */
    onboarding: has('getOnboarding', 'acceptTerms', 'completeTraining', 'resetOnboarding'),
    routeUpload: has('requestRouteUpload', 'getRouteUploadProgress'),
    updates,
    /** UI visibility: stays on while offline, connecting, or starting up installed software. */
    show: {
      live: assumeDriving || live,
      navigation: assumeDriving || navigation,
      programSettings: assumeDriving || programSettings,
      parameters: assumeDriving || parameters,
      telemetry: assumeDriving || telemetry,
      updates: assumeDriving || updates,
      drivingHome: assumeDriving || live || navigation,
    },
  }
}

export type DeviceFeatures = ReturnType<typeof deviceFeatures>

/** The agent lists its methods in getCapabilities (os.methods), a program in program.methods. Unknown until getCapabilities answers. */
export const hasDeviceMethod = (capabilities: DeviceCapabilities | undefined, method: string) => !!capabilities?.os.methods.includes(method) || !!capabilities?.program?.methods.includes(method)
