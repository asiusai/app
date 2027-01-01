import type { DeviceCapabilities } from './device-methods.ts'

/** UI features the installed stack provides. Device features from VamOS are always available. */
export function deviceFeatures(capabilities?: DeviceCapabilities) {
  const methods = new Set(capabilities?.stack?.methods ?? [])
  const has = (...names: string[]) => names.every((name) => methods.has(name))
  const live = has('prepareLive', 'startStream')
  const navigation = has('setNavigationDestination', 'getNavigationRoute')
  const programSettings = has('getParams', 'setParams')
  const parameters = programSettings
  const telemetry = has('getMessage')
  const updates = has('checkSoftwareUpdate', 'downloadSoftwareUpdate', 'installSoftwareUpdate', 'setUpdateBranch')
  const stackRunning = !!capabilities?.stack?.name
  // Keep Home and Settings driving UI visible while offline, connecting, or starting an installed stack.
  // Hide them only when no stack is installed or when a running stack explicitly omits those methods.
  const assumeDriving = !capabilities || (!!capabilities.stack && !stackRunning)
  return {
    /** getCapabilities answered for this device. */
    known: !!capabilities,
    /** Storage permission: view drives and recordings. Assumed until getCapabilities answers. */
    storage: !capabilities || capabilities.permissions.storage,
    /** Write permission: settings, stack, access, terminal, files. Assumed until getCapabilities answers. */
    write: !capabilities || capabilities.permissions.write,
    /** A stack is installed. Null while unknown. */
    stackInstalled: capabilities ? !!capabilities.stack : null,
    stackRunning,
    programSettings,
    parameters,
    telemetry,
    live,
    localVideo: live && has('startLocalVideo', 'renewLocalVideo', 'stopLocalVideo'),
    navigation,
    /** Live or navigation: a driving program. */
    drivingHome: live || navigation,
    /** Program terms and training pages. Service registration is a device feature. */
    onboarding: has('getOnboarding', 'setOnboarding'),
    routeUpload: has('requestRouteUpload', 'getRouteUploadProgress'),
    updates,
    /** UI visibility: stays on while offline, connecting, or starting up an installed stack. */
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

/** vamosd lists its methods in getCapabilities (os.methods), installed stack in stack.methods. Unknown until getCapabilities answers. */
export const hasDeviceMethod = (capabilities: DeviceCapabilities | undefined, method: string) => !!capabilities?.os.methods.includes(method) || !!capabilities?.stack?.methods?.includes(method)
