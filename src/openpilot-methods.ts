import { z } from 'zod'

const SuccessResponse = z.object({
  success: z.number(),
  error: z.string().optional(),
  returncode: z.number().optional(),
})

const NetworkState = z.object({
  capabilities: z.object({ hotspot: z.boolean(), cellular: z.boolean(), localVideo: z.boolean().optional() }),
  currentNetworkMetered: z.number(),
  gsmApn: z.string(),
  gsmMetered: z.boolean(),
  gsmRoaming: z.boolean(),
  localIp: z.string(),
  localIps: z.array(z.object({ interface: z.string(), address: z.string() })),
  networkMetered: z.boolean(),
  networkType: z.number(),
  networks: z.array(z.record(z.string(), z.unknown())),
  operation: z
    .object({
      action: z.string(),
      ssid: z.string(),
      state: z.string(),
      error: z.string(),
      updatedAt: z.number(),
    })
    .optional(),
  tetheringActive: z.boolean(),
  tetheringPassword: z.string(),
  tetheringSsid: z.string(),
  wifi: z.record(z.string(), z.unknown()),
})

const TailscaleState = z.object({
  running: z.boolean(),
  connected: z.boolean(),
  user: z.string().nullable().optional(),
  backendState: z.string().optional(),
  authUrl: z.string().nullable().optional(),
  ips: z.array(z.string()).optional(),
  hostname: z.string().nullable().optional(),
  dnsName: z.string().nullable().optional(),
  online: z.boolean().optional(),
  relay: z.string().nullable().optional(),
  keyExpiry: z.string().nullable().optional(),
  error: z.string().optional(),
})

const NoParams = z.undefined()
const req = <Params extends z.ZodTypeAny, Result extends z.ZodTypeAny>(params: Params, result: Result) => ({ params, result })

// Agent methods: vamos docs/agent.md. Program methods: the installed program, for example openpilot/system/asius/methods.py.
export const SoftwareInfo = z.object({ url: z.string(), branch: z.string().nullable().optional(), path: z.string().optional(), installedAt: z.number().optional() })
export type SoftwareInfo = z.infer<typeof SoftwareInfo>
export const SoftwareInstall = z.object({ state: z.enum(['idle', 'installing', 'installed', 'failed']), url: z.string().optional(), branch: z.string().nullable().optional(), error: z.string().nullable().optional() })
export type SoftwareInstall = z.infer<typeof SoftwareInstall>
export const SoftwareBranches = z.object({ url: z.string(), default: z.string().nullable().optional(), branches: z.array(z.string()) })
export type SoftwareBranches = z.infer<typeof SoftwareBranches>
export const ProgramInfo = z.object({ name: z.string(), version: z.string().nullable().optional(), methods: z.array(z.string()).default([]) })
export const DeviceCapabilities = z.object({ os: z.object({ version: z.string().nullable().optional() }).passthrough(), program: ProgramInfo.nullable(), software: SoftwareInfo.nullable() })
export type DeviceCapabilities = z.infer<typeof DeviceCapabilities>
const Accepted = z.unknown()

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
export const OnboardingPage = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['info', 'cabin-check', 'record-front']),
  title: z.string().trim().min(1).max(200),
  items: z.array(OnboardingText).max(20),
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

export const OPENPILOT_METHODS = {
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
    z.object({ success: z.number(), error: z.string().optional() }),
  ),
  getRecentNavDestinations: req(NoParams, z.array(NavDestination).max(20)),
  clearNavDestination: req(NoParams, z.object({ success: z.number() })),
  getOnboarding: req(NoParams, ProgramOnboarding),
  acceptTerms: { params: z.object({ version: z.string() }), result: OnboardingStatus },
  setServiceHosts: { params: z.object({ api: z.string(), storage: z.string() }), result: z.object({ api: z.string(), storage: z.string() }) },
  getServiceRegistration: { params: z.object({ challenge: z.string().regex(/^[a-f0-9]{64}$/), terms: z.string() }), result: z.string() },
  completeTraining: { params: z.object({ version: z.string(), recordFront: z.boolean(), shareDrivingData: z.boolean() }), result: OnboardingStatus },
  resetOnboarding: { params: z.undefined(), result: OnboardingStatus },

  getParamCatalog: req(z.object({ after: z.string().optional(), limit: z.number().int().min(1).max(40).optional() }).optional(), ParamCatalog),
  readParamValue: req(z.object({ name: z.string(), revision: z.string(), offset: z.number().int().nonnegative().optional() }), ParamChunk),
  writeParamValue: req(z.object({ name: z.string(), revision: z.string(), uploadId: z.string(), offset: z.number().int().nonnegative(), chunk: z.string(), final: z.boolean(), clear: z.boolean().optional() }), ParamWriteResult),
  echo: req(z.object({ s: z.string() }), z.string()),
  getTimeChallenge: req(NoParams, z.object({ challenge: z.string() })),
  syncTime: req(z.object({ challenge: z.string(), unixTimeMs: z.number().finite() }), z.object({ accepted: z.boolean(), correction: z.string() })),
  getMessage: req(z.object({ service: z.string(), timeout: z.number().optional() }), z.record(z.string(), z.unknown())),
  getVersion: req(NoParams, z.record(z.string(), z.unknown())),
  getCapabilities: req(NoParams, DeviceCapabilities),
  getSoftware: req(NoParams, SoftwareInfo.nullable()),
  installSoftware: req(z.object({ url: z.string().trim().min(1).max(2048), branch: z.string().trim().min(1).max(255).optional() }), Accepted),
  uninstallSoftware: req(NoParams, Accepted),
  getSoftwareBranches: req(z.object({ url: z.string().trim().min(1).max(2048) }), SoftwareBranches),
  checkOsUpdate: req(NoParams, z.object({ version: z.string().nullable().optional(), update: z.unknown().optional() }).passthrough()),
  installOsUpdate: req(NoParams, Accepted),
  getParams: req(z.object({ names: z.array(z.string()).max(256) }), z.record(z.string(), z.unknown())),
  saveParams: req(z.object({ params_to_update: z.record(z.string(), z.unknown()) }), z.record(z.string(), z.string())),
  setDeviceName: req(z.object({ name: z.string() }), z.object({ name: z.string() })),
  getAuthorizedPeers: req(
    NoParams,
    z.object({
      peers: z.array(
        z.object({
          publicKey: z.string(),
          label: z.string().nullable().optional(),
          createdAt: z.unknown().optional(),
        }),
      ),
    }),
  ),
  removeAuthorizedPeer: req(z.object({ publicKey: z.string() }), z.object({ removed: z.boolean() })),
  getPairingUrl: req(NoParams, z.string()),
  setGithubUsername: req(z.object({ username: z.string() }), z.record(z.string(), z.string())),
  getTailscaleState: req(NoParams, TailscaleState),
  configureTailscale: req(z.object({ disconnect: z.boolean().optional() }).optional(), z.string().nullable()),
  getNetworkState: req(NoParams, NetworkState),
  refreshNetworks: req(NoParams, NetworkState),
  connectNetwork: req(z.object({ ssid: z.string(), password: z.string().optional(), hidden: z.boolean().optional() }), SuccessResponse),
  disconnectNetwork: req(z.object({ ssid: z.string().optional() }).optional(), SuccessResponse),
  forgetNetwork: req(z.object({ ssid: z.string() }), SuccessResponse),
  setTethering: req(z.object({ enabled: z.boolean() }), SuccessResponse),
  setTetheringPassword: req(z.object({ password: z.string() }), SuccessResponse),
  setCurrentNetworkMetered: req(z.object({ metered: z.union([z.number(), z.string()]) }), SuccessResponse),
  checkSoftwareUpdate: req(NoParams, SuccessResponse),
  downloadSoftwareUpdate: req(NoParams, SuccessResponse),
  setUpdateBranch: req(z.object({ branch: z.string() }), SuccessResponse),
  factoryReset: req(NoParams, SuccessResponse),
  installSoftwareUpdate: req(NoParams, SuccessResponse),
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
  renewLocalVideo: req(z.object({ lease: z.string() }), SuccessResponse),
  stopLocalVideo: req(z.object({ lease: z.string() }), SuccessResponse),
  startLocalStream: req(
    z.object({
      lease: z.string(),
      sdp: z.string(),
      cameras: z.array(z.enum(['road', 'wideRoad', 'driver'])).length(1),
      bridge_services_out: z.array(z.string()).max(0),
      inCar: z.boolean(),
      privateLive: z.enum(['h264', 'jpeg']),
    }),
    z.object({ sdp: z.string(), type: z.string(), liveKeys: z.string(), time: z.number().optional() }),
  ),
  startStream: req(
    z.object({
      sdp: z.string(),
      cameras: z.array(z.enum(['road', 'wideRoad', 'driver'])).max(3),
      bridge_services_out: z.array(z.string()),
      enabled: z.boolean().optional(),
      inCar: z.boolean().optional(),
      privateLive: z.enum(['h264', 'jpeg']).optional(),
    }),
    z.object({ sdp: z.string(), type: z.string(), liveKeys: z.string().optional(), time: z.number().optional() }),
  ),
  getRouteUploadProgress: req(z.object({}), z.object({ path: z.string(), sent: z.number().nonnegative(), total: z.number().nonnegative(), updated: z.number() }).nullable()),
  requestRouteUpload: req(z.object({ paths: z.array(z.string()).min(1).max(256) }), z.object({ queued: z.array(z.string()), uploaded: z.array(z.string()) })),
} as const

export type OpenpilotMethod = keyof typeof OPENPILOT_METHODS
export type OpenpilotParams<T extends OpenpilotMethod> = z.infer<(typeof OPENPILOT_METHODS)[T]['params']>
export type OpenpilotResponse<T extends OpenpilotMethod> = z.infer<(typeof OPENPILOT_METHODS)[T]['result']>

/** Methods the VamOS agent serves itself. Every other method needs an installed program that registers it. */
export const AGENT_METHODS: ReadonlySet<string> = new Set([
  'echo', 'getVersion', 'getCapabilities', 'setDeviceName', 'getAuthorizedPeers', 'removeAuthorizedPeer', 'getPairingUrl', 'setGithubUsername', 'getTailscaleState', 'configureTailscale',
  'getNetworkState', 'refreshNetworks', 'connectNetwork', 'disconnectNetwork', 'forgetNetwork', 'setTethering', 'setTetheringPassword', 'setCurrentNetworkMetered',
  'getTimeChallenge', 'syncTime', 'setServiceHosts', 'getServiceRegistration', 'checkOsUpdate', 'installOsUpdate', 'getSoftware', 'getSoftwareBranches', 'installSoftware', 'uninstallSoftware', 'factoryReset', 'getParams', 'saveParams',
] satisfies OpenpilotMethod[])
