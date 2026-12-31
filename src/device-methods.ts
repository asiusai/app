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

const NoParams = z.undefined()
const req = <Params extends z.ZodTypeAny, Result extends z.ZodTypeAny>(params: Params, result: Result) => ({ params, result })

export const StackInfo = z.object({
  url: z.string().nullable().optional(),
  branch: z.string().nullable().optional(),
  path: z.string().optional(),
  installedAt: z.number().optional(),
  name: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  methods: z.array(z.string()).optional(),
})
export type StackInfo = z.infer<typeof StackInfo>
export const StackInstall = z.object({ state: z.enum(['idle', 'installing', 'installed', 'failed']), url: z.string().optional(), branch: z.string().nullable().optional(), error: z.string().nullable().optional() })
export type StackInstall = z.infer<typeof StackInstall>
export const StackBranches = z.object({ url: z.string(), default: z.string().nullable().optional(), branches: z.array(z.string()) })
export type StackBranches = z.infer<typeof StackBranches>
/** Separate permissions of authorized peers (vamos docs/vamosd.md, "Permissions"). */
export const PeerPermissions = z
  .object({
    storage: z.boolean(),
    read: z.boolean(),
    write: z.boolean(),
  })
  .transform((value) => ({
    storage: value.storage || value.write,
    read: value.read || value.write,
    write: value.write,
  }))
export type PeerPermissions = z.infer<typeof PeerPermissions>
export const FULL_PERMISSIONS: PeerPermissions = { storage: true, read: true, write: true }
export const READ_PERMISSIONS: PeerPermissions = { storage: true, read: true, write: false }
export const STORAGE_PERMISSIONS: PeerPermissions = { storage: true, read: false, write: false }

export const DeviceCapabilities = z.object({
  /** The caller's permissions. os.methods and stack.methods list only the methods that these permissions allow. */
  permissions: PeerPermissions.default(FULL_PERMISSIONS),
  os: z.object({ version: z.string(), methods: z.array(z.string()) }),
  stack: StackInfo.nullable(),
})
export type DeviceCapabilities = z.infer<typeof DeviceCapabilities>
/** The vamos-update install state (live state osUpdate). */
export const OsUpdateState = z.object({
  state: z.string(),
  phase: z.string().nullable(),
  progress: z.number().nullable(),
  version: z.string().nullable(),
  error: z.string().nullable(),
})
export type OsUpdateState = z.infer<typeof OsUpdateState>
/** VamOS settings: getSettings, setSettings, and live state settings. */
export const DeviceSettings = z.object({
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
export const WritableDeviceSettings = DeviceSettings.pick({ SshEnabled: true, PhysicalPasswordLogin: true, ApiHost: true })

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
  pattern: z.enum(['blue', 'green', 'cyan', 'comet-blue', 'blink-orange', 'red', 'blink-red', 'purple', 'blink-blue', 'pulse-amber']),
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

const NavigationChunkRequest = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), offset: z.number().int().nonnegative().optional(), preview: z.boolean().optional() })
const NavigationChunk = z.object({ revision: z.string(), offset: z.number().int(), total: z.number().int().positive().max(8388608), chunk: z.string().max(4096), nextOffset: z.number().int(), done: z.boolean() })

const StreamOffer = z.object({
  sdp: z.string(),
  cameras: z.array(z.enum(['road', 'wideRoad', 'driver'])).max(3),
  bridgeServicesOut: z.array(z.string()),
  enabled: z.boolean().optional(),
  inCar: z.boolean().optional(),
  lease: z.string().optional(),
})
const StreamAnswer = z.object({ sdp: z.string(), type: z.literal('answer'), time: z.number().optional() })

/** Methods of vamosd (vamos docs/vamosd.md). getCapabilities lists them as os.methods. */
export const AGENT_METHOD_SCHEMAS = {
  echo: req(z.object({ message: z.string() }), z.string()),
  getCapabilities: req(NoParams, DeviceCapabilities),
  setDeviceName: req(z.object({ name: z.string() }), z.object({ name: z.string() })),
  getSettings: req(z.object({ names: z.array(DeviceSettings.keyof()).optional() }).optional(), DeviceSettings.partial()),
  setSettings: req(z.object({ settings: z.partialRecord(WritableDeviceSettings.keyof(), z.union([z.boolean(), z.string()]).nullable()) }), WritableDeviceSettings.partial()),
  getAuthorizedPeers: req(
    NoParams,
    z.object({
      peers: z.array(
        z.object({
          publicKey: z.string(),
          label: z.string().nullable().optional(),
          createdAt: z.unknown().optional(),
          expiresAt: z.number().nullable().optional(),
          permissions: PeerPermissions.default(FULL_PERMISSIONS),
        }),
      ),
    }),
  ),
  removeAuthorizedPeer: req(z.object({ publicKey: z.string() }), z.object({ removed: z.boolean() })),
  setAuthorizedPeer: req(
    z.object({
      publicKey: z.string(),
      permissions: PeerPermissions,
      storagePublicKey: z.string().optional(),
      label: z.string().optional(),
      expiresAt: z.number().int().nullable().optional(),
    }),
    z.object({ publicKey: z.string(), permissions: PeerPermissions, expiresAt: z.number().nullable().optional() }),
  ),
  getPairingUrl: req(z.object({ permissions: PeerPermissions, expiresAt: z.number().int().nullable().optional() }), z.string()),
  execCommand: req(
    z.object({ command: z.string(), cwd: z.string().optional(), timeoutMs: z.number().int().optional(), maxOutputBytes: z.number().int().optional() }),
    z.object({ exitCode: z.number().int().nullable(), stdout: z.string(), stderr: z.string(), timedOut: z.boolean(), truncated: z.boolean() }),
  ),
  startCommand: req(z.object({ command: z.string(), cwd: z.string().optional() }), z.object({ sessionId: z.string() })),
  pollCommand: req(
    z.object({ sessionId: z.string(), maxBytes: z.number().int().optional() }),
    z.object({ sessionId: z.string(), running: z.boolean(), exitCode: z.number().int().nullable(), stdout: z.string(), stderr: z.string(), truncated: z.boolean() }),
  ),
  stopCommand: req(z.object({ sessionId: z.string() }), z.object({ sessionId: z.string(), stopped: z.boolean(), exitCode: z.number().int().nullable() })),
  listFiles: req(
    z.object({ path: z.string(), maxEntries: z.number().int().optional(), offset: z.number().int().nonnegative().optional() }),
    z.object({ path: z.string(), entries: z.array(z.object({ name: z.string(), type: z.string(), size: z.number(), mtime: z.number() })), truncated: z.boolean() }),
  ),
  readFile: req(
    z.object({ path: z.string(), startLine: z.number().int().optional(), endLine: z.number().int().optional(), maxBytes: z.number().int().optional() }),
    z.object({ path: z.string(), content: z.string(), totalLines: z.number(), startLine: z.number(), endLine: z.number(), size: z.number(), truncated: z.boolean() }),
  ),
  writeFile: req(z.object({ path: z.string(), content: z.string() }), z.object({ path: z.string(), bytes: z.number() })),
  editFile: req(z.object({ path: z.string(), oldText: z.string(), newText: z.string(), replaceAll: z.boolean().optional() }), z.object({ path: z.string(), replacements: z.number() })),
  searchFiles: req(
    z.object({ path: z.string(), query: z.string(), maxMatches: z.number().int().optional() }),
    z.object({ path: z.string(), matches: z.array(z.object({ path: z.string(), line: z.number(), text: z.string() })), truncated: z.boolean() }),
  ),
  setGithubUsername: req(z.object({ username: z.string() }), z.object({ username: z.string().nullable() })),
  getNetworkState: req(z.object({ scan: z.boolean().optional() }).optional(), NetworkState),
  connectNetwork: req(z.object({ ssid: z.string(), password: z.string().optional(), hidden: z.boolean().optional() }), Done),
  disconnectNetwork: req(z.object({ ssid: z.string().optional() }).optional(), Done),
  forgetNetwork: req(z.object({ ssid: z.string() }), Done),
  setNetworkMetered: req(z.object({ metered: NetworkMetered }), Done),
  getTimeChallenge: req(NoParams, z.object({ challenge: z.string() })),
  syncTime: req(z.object({ challenge: z.string(), unixTimeMs: z.number().finite() }), z.object({ accepted: z.boolean(), correction: z.string() })),
  installStack: req(z.object({ url: z.string().trim().min(1).max(2048), branch: z.string().trim().min(1).max(255).optional() }), StackInfo),
  uninstallStack: req(NoParams, z.object({ removed: z.string().nullable() })),
  getStackBranches: req(z.object({ url: z.string().trim().min(1).max(2048) }), StackBranches),
  factoryReset: req(NoParams, Done),
} as const

/** Methods of openpilot (openpilot/system/asius/methods.py). Other stacks provide their own subset; check stack.methods. */
export const STACK_METHOD_SCHEMAS = {
  getParams: req(z.object({ names: z.array(z.string()).max(256).optional() }).optional(), z.record(z.string(), z.unknown())),
  setParams: req(z.object({ params: z.record(z.string(), z.unknown()) }), Done),
  getMessage: req(z.object({ service: z.string(), timeout: z.number().optional() }), z.record(z.string(), z.unknown())),

  claimHttpRequest: req(
    z.object({ requestId: z.string().regex(/^[a-f0-9]{32}$/) }),
    z.object({
      accepted: z.boolean(),
      lease: z.string().regex(/^[a-f0-9]{32}$/).optional(),
      method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).optional(),
      url: z.string().url().optional(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().optional(),
    }),
  ),
  sendHttpResponse: req(
    z.object({
      requestId: z.string().regex(/^[a-f0-9]{32}$/),
      lease: z.string().regex(/^[a-f0-9]{32}$/),
      status: z.number().int().min(200).max(599).optional(),
      total: z.number().int().positive().max(8388608).optional(),
      digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      offset: z.number().int().nonnegative().optional(),
      chunk: z.string().max(4096).optional(),
      cancel: z.boolean().optional(),
    }),
    z.object({
      nextOffset: z.number().int().nonnegative().optional(),
      done: z.boolean().optional(),
      cancelled: z.boolean().optional(),
    }),
  ),
  getNavigationRoute: req(NavigationChunkRequest, NavigationChunk),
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
  setNavigationDestination: req(
    z.object({
      destination: NavDestination.extend({
        previewRevision: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        routeIndex: z.number().int().min(0).max(2).optional(),
      }).nullable(),
    }),
    Done,
  ),
  getRecentNavigationDestinations: req(NoParams, z.array(NavDestination).max(20)),

  getOnboarding: req(NoParams, ProgramOnboarding),
  setOnboarding: req(
    z.object({
      onboarding: z
        .object({
          termsVersion: z.string().optional(),
          trainingVersion: z.string().optional(),
          recordFront: z.boolean().optional(),
        })
        .nullable(),
    }),
    OnboardingStatus,
  ),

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
  startStream: req(StreamOffer, StreamAnswer),
  getRouteUploadProgress: req(z.object({}), z.object({ path: z.string(), sent: z.number().nonnegative(), total: z.number().nonnegative(), updated: z.number(), error: z.string().optional() }).nullable()),
  requestRouteUpload: req(z.object({ paths: z.array(z.string()).min(1).max(256) }), z.object({ queued: z.array(z.string()), uploaded: z.array(z.string()) })),
  setStorageHost: req(z.object({ storage: z.string(), terms: z.string().optional(), verification: z.string().max(2048).optional() }), z.object({ storage: z.string() })),
} as const

/** Every method the app can call. Agent methods are always there; stack methods need an installed stack that registered them. */
export const DEVICE_METHODS = { ...AGENT_METHOD_SCHEMAS, ...STACK_METHOD_SCHEMAS } as const

export type DeviceMethod = keyof typeof DEVICE_METHODS
export type DeviceMethodParams<T extends DeviceMethod> = z.infer<(typeof DEVICE_METHODS)[T]['params']>
export type DeviceMethodResult<T extends DeviceMethod> = z.infer<(typeof DEVICE_METHODS)[T]['result']>

