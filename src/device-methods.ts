import { z } from 'zod'

/** Result of an action without data. A failure is a JSON-RPC error, never a result. */
const Done = z.null().optional()

export const NetworkOperation = z.object({ action: z.string(), ssid: z.string(), state: z.enum(['idle', 'running', 'succeeded', 'failed']), error: z.string(), updatedAt: z.number() })
export const WifiNetwork = z.object({
  ssid: z.string(),
  strength: z.number(),
  secured: z.boolean(),
  saved: z.boolean(),
  connected: z.boolean(),
  connecting: z.boolean(),
  passwordRequired: z.boolean(),
})
export type WifiNetwork = z.infer<typeof WifiNetwork>
export const NetworkMetered = z.enum(['metered', 'unmetered', 'default'])
export type NetworkMetered = z.infer<typeof NetworkMetered>
export const NetworkState = z.object({
  networkType: z.enum(['wifi', 'ethernet', 'none']),
  metered: NetworkMetered,
  wifi: z.object({ ssid: z.string().nullable(), status: z.enum(['connected', 'connecting', 'disconnected']) }),
  networks: z.array(WifiNetwork),
  operation: NetworkOperation,
  localIp: z.string(),
  localIps: z.array(z.object({ interface: z.string(), address: z.string() })),
})
export type NetworkState = z.infer<typeof NetworkState>

const TailscaleState = z.object({
  running: z.boolean(),
  connected: z.boolean(),
  user: z.string().nullable().optional(),
  authUrl: z.string().nullable().optional(),
  ips: z.array(z.string()).optional(),
  hostname: z.string().nullable().optional(),
  dnsName: z.string().nullable().optional(),
  error: z.string().optional(),
})

const NoParams = z.undefined()
const req = <Params extends z.ZodTypeAny, Result extends z.ZodTypeAny>(params: Params, result: Result) => ({ params, result })

export const SoftwareInfo = z.object({ url: z.string(), branch: z.string().nullable().optional(), path: z.string().optional(), installedAt: z.number().optional() })
export type SoftwareInfo = z.infer<typeof SoftwareInfo>
export const SoftwareInstall = z.object({ state: z.enum(['idle', 'installing', 'installed', 'failed']), url: z.string().optional(), branch: z.string().nullable().optional(), error: z.string().nullable().optional() })
export type SoftwareInstall = z.infer<typeof SoftwareInstall>
export const SoftwareBranches = z.object({ url: z.string(), default: z.string().nullable().optional(), branches: z.array(z.string()) })
export type SoftwareBranches = z.infer<typeof SoftwareBranches>
export const ProgramInfo = z.object({ name: z.string(), version: z.string().nullable().optional(), methods: z.array(z.string()).default([]) })
/** Access roles of authorized apps (vamos docs/agent.md, "Roles"). Storage apps never connect. */
export const AppRole = z.enum(['write', 'read', 'storage'])
export type AppRole = z.infer<typeof AppRole>
export const DeviceCapabilities = z.object({
  /** The caller's role. os.methods and program.methods list only the methods that this role may call. */
  role: z.enum(['write', 'read']).default('write'),
  os: z.object({ version: z.string(), methods: z.array(z.string()) }),
  program: ProgramInfo.nullable(),
  software: SoftwareInfo.nullable(),
})
export type DeviceCapabilities = z.infer<typeof DeviceCapabilities>
/** The vamos-update install state (live state osUpdate and checkOsUpdate.state). */
export const OsUpdateState = z.object({
  state: z.string(),
  phase: z.string().nullable(),
  progress: z.number().nullable(),
  version: z.string().nullable(),
  error: z.string().nullable(),
})
export type OsUpdateState = z.infer<typeof OsUpdateState>
export const OsUpdateCheck = z.object({ current: z.string(), available: z.object({ version: z.string() }).nullable(), state: OsUpdateState.nullable() })
/** VamOS settings: getSettings, setSettings, and live state settings. */
export const DeviceSettings = z.object({
  ApiEnabled: z.boolean(),
  ApiHost: z.string(),
  AppTerminalEnabled: z.boolean(),
  DeviceName: z.string().nullable(),
  GithubSshKeys: z.string().nullable(),
  GithubUsername: z.string().nullable(),
  PhysicalPasswordLogin: z.boolean(),
  SshEnabled: z.boolean(),
})
export type DeviceSettings = z.infer<typeof DeviceSettings>
export type DeviceSettingName = keyof DeviceSettings
export const WritableDeviceSettings = DeviceSettings.pick({ SshEnabled: true, PhysicalPasswordLogin: true, ApiEnabled: true })

export const DeviceParameter = z.object({
  name: z.string(),
  type: z.string(),
  value: z.string().nullable(),
  defaultValue: z.string().nullable(),
  isSet: z.boolean().nullable(),
  size: z.number().int().nonnegative(),
  revision: z.string(),
  readOnlyReason: z.string().nullable(),
})
export type DeviceParameter = z.infer<typeof DeviceParameter>
export const ParamCatalog = z.object({ params: z.array(DeviceParameter), next: z.string().nullable(), total: z.number().int().nonnegative(), canEdit: z.boolean() })
export const ParamChunk = z.object({ chunk: z.string(), nextOffset: z.number().int().nonnegative(), done: z.boolean() })
export const ParamWriteResult = z.object({ nextOffset: z.number().int().nonnegative(), parameter: DeviceParameter.nullable() })

export const OnboardingStatus = z.object({
  termsVersion: z.string(),
  trainingVersion: z.string(),
  termsAccepted: z.boolean(),
  trainingCompleted: z.boolean(),
  complete: z.boolean(),
})
export type OnboardingStatus = z.infer<typeof OnboardingStatus>

const OnboardingText = z.string().trim().min(1).max(1000)
const OnboardingLink = z.object({ label: z.string().trim().min(1).max(200), url: z.url({ protocol: /^https$/ }) })
export const OnboardingLight = z.object({
  pattern: z.enum(['blue', 'green', 'cyan', 'blink-orange', 'red', 'blink-red', 'purple', 'blink-blue', 'pulse-amber']),
  title: OnboardingText,
  description: OnboardingText,
})
export const OnboardingPage = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['info', 'cabin-check', 'record-front']),
  title: z.string().trim().min(1).max(200),
  items: z.array(OnboardingText).max(20),
  lights: z.array(OnboardingLight).max(10).optional(),
  link: OnboardingLink.optional(),
})
export type OnboardingPage = z.infer<typeof OnboardingPage>
/** Terms and training pages of the installed program. */
export const ProgramOnboarding = z.object({
  terms: z.object({ version: z.string().min(1), title: z.string().trim().min(1).max(200), url: z.url({ protocol: /^https$/ }), items: z.array(OnboardingText).max(20) }),
  training: z.object({ version: z.string().min(1), pages: z.array(OnboardingPage).max(30) }),
})
export type ProgramOnboarding = z.infer<typeof ProgramOnboarding>

export const NavDestination = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  name: z.string().trim().min(1).max(256),
  address: z.string().trim().max(1024),
})

const NavigationChunkRequest = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), offset: z.number().int().nonnegative().optional() })
const NavigationChunk = z.object({ revision: z.string(), offset: z.number().int(), total: z.number().int().positive().max(8388608), chunk: z.string().max(4096), nextOffset: z.number().int(), done: z.boolean() })

const StreamOffer = z.object({
  sdp: z.string(),
  cameras: z.array(z.enum(['road', 'wideRoad', 'driver'])).max(3),
  bridgeServicesOut: z.array(z.string()),
  enabled: z.boolean().optional(),
  inCar: z.boolean().optional(),
})
const StreamAnswer = z.object({ sdp: z.string(), type: z.literal('answer'), time: z.number().optional() })

/** Methods of the VamOS agent (vamos docs/agent.md). getCapabilities lists them as os.methods. */
export const AGENT_METHOD_SCHEMAS = {
  echo: req(z.object({ s: z.string() }), z.string()),
  getCapabilities: req(NoParams, DeviceCapabilities),
  getDeviceName: req(NoParams, z.string()),
  setDeviceName: req(z.object({ name: z.string() }), z.object({ name: z.string() })),
  getSettings: req(z.object({ names: z.array(DeviceSettings.keyof()).optional() }).optional(), DeviceSettings.partial()),
  setSettings: req(z.object({ settings: z.partialRecord(WritableDeviceSettings.keyof(), z.boolean().nullable()) }), WritableDeviceSettings.partial()),
  getAuthorizedPeers: req(
    NoParams,
    z.object({
      peers: z.array(
        z.object({
          publicKey: z.string(),
          label: z.string().nullable().optional(),
          createdAt: z.unknown().optional(),
          role: AppRole.default('write'),
        }),
      ),
    }),
  ),
  removeAuthorizedPeer: req(z.object({ publicKey: z.string() }), z.object({ removed: z.boolean() })),
  setPeerRole: req(z.object({ publicKey: z.string(), role: AppRole }), z.object({ publicKey: z.string(), role: AppRole })),
  addStoragePeer: req(z.object({ publicKey: z.string(), storagePublicKey: z.string(), label: z.string() }), z.object({ publicKey: z.string(), role: AppRole })),
  getPairingUrl: req(z.object({ role: AppRole }), z.string()),
  setGithubUsername: req(z.object({ username: z.string() }), z.object({ username: z.string().nullable() })),
  getTailscaleState: req(NoParams, TailscaleState),
  configureTailscale: req(z.object({ disconnect: z.boolean().optional() }).optional(), z.string().nullable()),
  getNetworkState: req(NoParams, NetworkState),
  refreshNetworks: req(NoParams, NetworkState),
  connectNetwork: req(z.object({ ssid: z.string(), password: z.string().optional(), hidden: z.boolean().optional() }), Done),
  disconnectNetwork: req(z.object({ ssid: z.string().optional() }).optional(), Done),
  forgetNetwork: req(z.object({ ssid: z.string() }), Done),
  setNetworkMetered: req(z.object({ metered: NetworkMetered }), Done),
  getTimeChallenge: req(NoParams, z.object({ challenge: z.string() })),
  syncTime: req(z.object({ challenge: z.string(), unixTimeMs: z.number().finite() }), z.object({ accepted: z.boolean(), correction: z.string() })),
  checkOsUpdate: req(NoParams, OsUpdateCheck),
  installOsUpdate: req(NoParams, Done),
  getSoftware: req(NoParams, z.object({ installed: SoftwareInfo.nullable(), install: SoftwareInstall })),
  installSoftware: req(z.object({ url: z.string().trim().min(1).max(2048), branch: z.string().trim().min(1).max(255).optional() }), SoftwareInfo),
  uninstallSoftware: req(NoParams, z.object({ removed: z.string().nullable() })),
  getSoftwareBranches: req(z.object({ url: z.string().trim().min(1).max(2048) }), SoftwareBranches),
  factoryReset: req(NoParams, Done),
  getServiceRegistration: req(z.object({ terms: z.string() }), z.object({ authorization: z.string(), body: z.string() })),
  setServiceHosts: req(z.object({ api: z.string(), storage: z.string() }), z.object({ api: z.string(), storage: z.string().nullable() })),
} as const

/** Methods of the openpilot program (openpilot/system/asius/methods.py). Other programs provide their own subset; check program.methods. */
export const PROGRAM_METHOD_SCHEMAS = {
  getVersion: req(NoParams, z.record(z.string(), z.unknown())),
  getParams: req(z.object({ names: z.array(z.string()).max(256) }), z.record(z.string(), z.unknown())),
  saveParams: req(z.object({ params: z.record(z.string(), z.unknown()) }), Done),
  getParamCatalog: req(z.object({ after: z.string().optional(), limit: z.number().int().min(1).max(40).optional() }).optional(), ParamCatalog),
  readParamValue: req(z.object({ name: z.string(), revision: z.string(), offset: z.number().int().nonnegative().optional() }), ParamChunk),
  writeParamValue: req(z.object({ name: z.string(), revision: z.string(), uploadId: z.string(), offset: z.number().int().nonnegative(), chunk: z.string(), final: z.boolean(), clear: z.boolean().optional() }), ParamWriteResult),
  getMessage: req(z.object({ service: z.string(), timeout: z.number().optional() }), z.record(z.string(), z.unknown())),

  claimNavigationRequest: req(z.object({ requestId: z.string().regex(/^[a-f0-9]{32}$/) }), z.object({ accepted: z.boolean(), lease: z.string().optional(), path: z.string().optional() })),
  releaseNavigationRequest: req(z.object({ requestId: z.string().regex(/^[a-f0-9]{32}$/), lease: z.string().regex(/^[a-f0-9]{32}$/) }), z.object({ released: z.boolean() })),
  writeNavigationResponse: req(
    z.object({
      requestId: z.string().regex(/^[a-f0-9]{32}$/),
      lease: z.string().regex(/^[a-f0-9]{32}$/),
      status: z.number().int().min(200).max(599),
      total: z.number().int().positive().max(8388608),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      offset: z.number().int().nonnegative(),
      chunk: z.string().max(4096),
    }),
    z.object({ nextOffset: z.number().int().nonnegative(), done: z.boolean() }),
  ),
  getNavigationState: req(NoParams, z.object({ status: z.enum(['idle', 'loading', 'waitingForGps', 'ready', 'error']), destination: NavDestination.optional(), revision: z.string().optional(), error: z.string().optional() }).passthrough()),
  getNavigationRoute: req(NavigationChunkRequest, NavigationChunk),
  getNavigationPreview: req(NavigationChunkRequest, NavigationChunk),
  previewNavigation: req(NavDestination, z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), origin: z.object({ latitude: z.number().finite(), longitude: z.number().finite() }), lastKnown: z.boolean() })),
  searchNavigation: req(
    z.object({
      query: z.string().trim().min(3).max(256),
      session: z.string().min(1).max(128),
      latitude: z.number().finite().min(-90).max(90).optional(),
      longitude: z.number().finite().min(-180).max(180).optional(),
      language: z.string().min(2).max(8).optional(),
    }),
    z.object({ suggestions: z.array(z.object({ mapbox_id: z.string(), name: z.string(), place_formatted: z.string().optional(), full_address: z.string().optional() })).max(6) }),
  ),
  retrieveNavigationLocation: req(z.object({ mapboxId: z.string().min(1).max(2048), session: z.string().min(1).max(128) }), z.object({ latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180) })),
  setNavDestination: req(
    NavDestination.extend({
      previewRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      routeIndex: z.number().int().min(0).max(2).optional(),
    }),
    Done,
  ),
  getRecentNavDestinations: req(NoParams, z.array(NavDestination).max(20)),
  clearNavDestination: req(NoParams, Done),

  getOnboarding: req(NoParams, ProgramOnboarding),
  acceptTerms: req(z.object({ version: z.string() }), OnboardingStatus),
  completeTraining: req(z.object({ version: z.string(), recordFront: z.boolean() }), OnboardingStatus),
  resetOnboarding: req(NoParams, OnboardingStatus),

  checkSoftwareUpdate: req(NoParams, Done),
  downloadSoftwareUpdate: req(NoParams, Done),
  setUpdateBranch: req(z.object({ branch: z.string() }), Done),
  installSoftwareUpdate: req(NoParams, Done),

  prepareLive: req(
    z.object({ phoneOnline: z.boolean() }),
    z.discriminatedUnion('mode', [
      z.object({
        mode: z.literal('internet'),
        expiresAt: z.number().finite(),
        iceServers: z
          .array(
            z.object({
              urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
              username: z.string().optional(),
              credential: z.string().optional(),
            }),
          )
          .min(1),
      }),
      z.object({ mode: z.literal('unavailable'), error: z.string() }),
    ]),
  ),
  startLocalVideo: req(NoParams, z.object({ ssid: z.string(), password: z.string(), lease: z.string(), address: z.string() })),
  renewLocalVideo: req(z.object({ lease: z.string() }), Done),
  stopLocalVideo: req(z.object({ lease: z.string() }), Done),
  startLocalStream: req(StreamOffer.extend({ lease: z.string(), cameras: z.array(z.enum(['road', 'wideRoad', 'driver'])).length(1), bridgeServicesOut: z.array(z.string()).max(0), inCar: z.boolean() }), StreamAnswer),
  startStream: req(StreamOffer, StreamAnswer),
  getRouteUploadProgress: req(z.object({}), z.object({ path: z.string(), sent: z.number().nonnegative(), total: z.number().nonnegative(), updated: z.number() }).nullable()),
  requestRouteUpload: req(z.object({ paths: z.array(z.string()).min(1).max(256) }), z.object({ queued: z.array(z.string()), uploaded: z.array(z.string()) })),
} as const

/** Every method the app can call. Agent methods are always there; program methods need a program that registered them. */
export const DEVICE_METHODS = { ...AGENT_METHOD_SCHEMAS, ...PROGRAM_METHOD_SCHEMAS } as const

export type DeviceMethod = keyof typeof DEVICE_METHODS
export type DeviceMethodParams<T extends DeviceMethod> = z.infer<(typeof DEVICE_METHODS)[T]['params']>
export type DeviceMethodResult<T extends DeviceMethod> = z.infer<(typeof DEVICE_METHODS)[T]['result']>

