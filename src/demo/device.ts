import { DemoNavigation, type DemoMapRequest } from './navigation.ts'
import { DEMO_DEVICE_PUBLIC_KEY, createDemoInvitation } from './identity.ts'
import type { DemoCloud } from './cloud.ts'
import { demoPosition, demoRecording } from './recording.ts'
import { AGENT_METHOD_SCHEMAS, DEVICE_METHODS, FULL_PERMISSIONS, READ_PERMISSIONS, STACK_METHOD_SCHEMAS, type DeviceMethod, type DeviceSettings, type PeerPermissions, type StackInfo } from '../device-methods.ts'
import { DEVICE_BUSY, DeviceRpcError, INVALID_PARAMS, METHOD_NOT_AVAILABLE } from '../device-errors.ts'

const toBase64 = (bytes: Uint8Array) => {
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(text)
}
const fromBase64 = (chunk: string) => Uint8Array.from(atob(chunk), (character) => character.charCodeAt(0))

// The agent refuses SSH changes while busy. The demo program refuses its test modes while driving.
const busyLocked = new Set(['SshEnabled', 'PhysicalPasswordLogin'])
const restricted = new Set(['JoystickDebugMode', 'LongitudinalManeuverMode', 'LateralManeuverMode', 'UpdaterTargetBranch'])
/** VamOS settings (getSettings, setSettings). They are not program params. */
const AGENT_PARAMS = ['SshEnabled', 'PhysicalPasswordLogin', 'AppTerminalEnabled', 'GithubUsername', 'GithubSshKeys', 'DeviceName', 'ApiHost']
const WRITABLE_SETTINGS = ['SshEnabled', 'PhysicalPasswordLogin', 'ApiHost']
const LIVE_SETTINGS = ['SshEnabled', 'PhysicalPasswordLogin', 'AppTerminalEnabled', 'ApiHost'] as const
const AGENT_METHODS = Object.keys(AGENT_METHOD_SCHEMAS)
const STACK_METHODS = Object.keys(STACK_METHOD_SCHEMAS)
const OS_VERSION = '18.17'
const DEMO_SCREEN_PUBLIC_KEY = 'DemoCarScreen1111111111111111111111111111111'
export const DEMO_SOFTWARE_URL = 'https://github.com/asiusai/openpilot'
const DEMO_PROGRAM = 'openpilot'
const RELEASE = { version: '1.0.0', commit: '5df3948', date: 'Dec 14' }
const UPDATE = { version: '1.0.1', commit: '89c77b0', date: 'Dec 16' }
const demoStack = (): StackInfo => ({ url: DEMO_SOFTWARE_URL, branch: 'master', path: '/data/openpilot', installedAt: Math.floor(Date.now() / 1000) })
/** Like the agent: GitHub `owner/repository` becomes an https URL. */
const repositoryUrl = (value: string) => {
  const url = value.trim()
  if (/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(url)) return `https://github.com/${url}`
  if (!/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9._~/-]+$/.test(url) || url.includes('..')) throw new Error('Use an https:// Git repository URL or owner/repository')
  return url
}
/** The demo can read only its own repository. */
const DEMO_BRANCHES = ['master', 'release']
const installPath = (url: string) => `/data/${url.replace(/\.git$/, '').replace(/\/+$/, '').split('/').pop() || 'program'}`
/** The same terms and training pages as the openpilot program's getOnboarding. */
const DEMO_ONBOARDING = {
  terms: {
    version: 'demo',
    title: 'openpilot terms',
    url: 'https://asius.ai/terms-of-service',
    items: ['openpilot is open-source driver assistance software.', 'Read and accept the Asius terms before you use it.'],
  },
  training: {
    version: 'demo',
    pages: [
      {
        id: 'welcome',
        kind: 'info',
        title: 'Welcome to openpilot',
        items: [
          'openpilot is a driver assistance system.',
          'It can assist with steering, accelerating, and braking.',
          'It works with an attentive driver, not without one. You must be ready to take over at all times.',
          'openpilot is not a self-driving car. You are fully responsible for driving the car.',
        ],
      },
      {
        id: 'engaging',
        kind: 'info',
        title: 'Engaging openpilot',
        items: [
          'Engage openpilot with your cruise control buttons.',
          'While engaged, you can override the accelerator and steering at any time.',
          "Disengage at any time by pressing the brake or your car's cancel button.",
          "See your car's manual for info and limits that may apply.",
        ],
        link: { label: 'openpilot limitations', url: 'https://docs.comma.ai/limitations' },
      },
      {
        id: 'cruise',
        kind: 'info',
        title: 'Adaptive cruise control',
        items: [
          'On certain supported cars, openpilot controls your speed.',
          'openpilot uses your set speed as a maximum, not a target speed to drive.',
          'It can slow for curves, stop for stop signs, stop for red lights, and more.',
          'Adjust the max speed using your cruise control buttons.',
        ],
      },
      {
        id: 'lane-change',
        kind: 'info',
        title: 'Changing lanes',
        items: [
          'openpilot can perform assisted lane changes.',
          'Above 20 mph (32 km/h), signal and nudge the wheel to initiate.',
          "Check the lane is clear. Once started, openpilot won't stop for other cars.",
        ],
      },
      {
        id: 'device-lights',
        kind: 'info',
        title: 'Device lights',
        items: [],
        lights: [
          { pattern: 'comet-blue', title: 'Starting', description: 'Booting, building, or starting software.' },
          { pattern: 'blue', title: 'Ready', description: 'Standing by or ready to engage when driving.' },
          { pattern: 'purple', title: 'Setup required', description: 'Finish setup in the Asius app before engaging.' },
          { pattern: 'cyan', title: 'Calibrating', description: 'Drive normally while the cameras calibrate. The lights fill up as it progresses.' },
          { pattern: 'green', title: 'Engaged', description: 'openpilot is actively assisting with steering and speed.' },
          { pattern: 'blink-orange', title: 'Pay attention', description: 'Driver monitoring alert. Look back at the road.' },
          { pattern: 'blink-red', title: 'Take over or fault', description: 'Take manual control immediately, or check the app.' },
        ],
      },
      {
        id: 'driver-monitoring',
        kind: 'cabin-check',
        title: 'Driver monitoring check',
        items: ['openpilot uses the cabin camera to monitor driver attentiveness.', 'If it does not have a clear view of the driver, unplug and remount.'],
      },
      { id: 'cabin-data', kind: 'record-front', title: 'Cabin camera data', items: ['Choose whether to record cabin video. It is optional.'] },
    ],
  },
}
/** Simulated time until driver monitoring finds a face in the driver view. */
const FACE_DELAY = 1500
const protectedParams = new Set(['DongleId', 'HardwareSerial', 'DeviceName', 'IsOnroad', 'IsOffroad', 'CarDetected', 'HasAcceptedTerms', 'CompletedTrainingVersion', 'GithubUsername', 'GithubSshKeys', 'AppTerminalEnabled', 'NavDestination'])
const defaults = () => ({
  DemoDriving: true,
  OpenpilotEnabledToggle: true,
  IsLdwEnabled: false,
  AlwaysOnDM: false,
  InitialCruiseSpeedKph: 40,
  VoiceAlertsEnabled: false,
  DisengageOnAccelerator: false,
  RecordFront: true,
  RecordAudio: false,
  IsDriverViewEnabled: false,
  IsMetric: true,
  SshEnabled: false,
  PhysicalPasswordLogin: true,
  AppTerminalEnabled: false,
  JoystickDebugMode: false,
  LongitudinalManeuverMode: false,
  LateralManeuverMode: false,
  ShowDebugInfo: false,
  GsmRoaming: false,
  GsmMetered: true,
  GsmApn: '',
  LongitudinalPersonality: 1,
  StorageUploadEnabled: true,
  HasAcceptedTerms: 'demo',
  CompletedTrainingVersion: 'demo',
  GithubUsername: '',
  GithubSshKeys: '',
  ApiHost: 'https://api.asius.ai',
  StorageHost: 'https://storage.asius.ai',
  CalibrationParams: 'demo-calibration',
  LiveTorqueParameters: null,
  LiveParametersV2: null,
  LiveDelay: null,
  DoReboot: false,
  DoShutdown: false,
  OnroadCycleRequested: false,
})
const defaultUpdater = () => ({ UpdaterState: 'idle', UpdaterProgress: 0, UpdateAvailable: false, UpdaterFetchAvailable: false, UpdateFailedCount: 0, UpdaterAvailableBranches: ['master', 'staging'], LastUpdateException: '' })
type Peer = { publicKey: string; label: string; createdAt: number; expiresAt?: number | null; permissions: PeerPermissions }
type StreamParams = { sdp: string; cameras: ('road' | 'wideRoad' | 'driver')[]; bridgeServicesOut: string[]; enabled?: boolean; inCar?: boolean }
type Options = {
  publicKey: string
  label: string
  /** The device's API and storage. Uploads end there. */
  cloud: DemoCloud
  emit: (name: string, payload: unknown) => void
  changed: () => void
  stream: (params: StreamParams) => Promise<unknown>
  fetchMap?: DemoMapRequest
  clock?: () => number
  /** Simulated repository download time. */
  installDelay?: number
  branchDelay?: number
}

/** A local virtual device. All mutations belong to this instance, never a real peer or hosted service. */
export class DemoDevice {
  readonly navigation: DemoNavigation
  readonly params: Record<string, unknown> = defaults()
  readonly peers = new Map<string, Peer>()
  name = 'Tesla Model 3'
  private clock: () => number
  private startedAt: number
  private readonly wallStartMs = Date.now()
  private bootAt: number
  private uptimeOffset = 193260
  private offlineUntil = 0
  private poweredOff = false
  private calibrationProgress = 30000
  private calibrationTick: number
  private branch = 'master'
  /** The installed program build. An update installs UPDATE; a new install gets RELEASE. */
  private build = RELEASE
  private update: { phase: 'checking' | 'downloading'; since: number } | undefined
  private softwareUpdate: Record<string, unknown> = defaultUpdater()
  /** The installed stack. The demo starts with its demo stack installed. */
  installed: StackInfo | null = demoStack()
  private installing = false
  private wifi = 'Asius'
  private savedNetworks = new Set(['Asius'])
  private networks = ['Asius', 'Garage']
  private metered = false
  private networkOperation: Record<string, unknown> | undefined
  private timeChallenge?: { value: string; expires: number }
  private upload?: { paths: string[]; since: number }
  /** The demo drive's files are on the device until a factory reset erases them. */
  private recordings = true
  /** Seconds driven. Position and speed follow the demo drive's GPS at this time. */
  private driveTime = 0
  private driveTick: number
  private terminal?: { id: string; input: string }
  private driverViewSince?: number
  constructor(private options: Options) {
    this.clock = options.clock ?? (() => performance.now())
    this.startedAt = this.bootAt = this.calibrationTick = this.driveTick = this.clock()
    this.navigation = new DemoNavigation(options.fetchMap, this.clock, demoPosition(0))
    this.addPeer(options.publicKey, options.label)
    // A car screen with read + storage permissions shows permissions in Access.
    this.peers.set(DEMO_SCREEN_PUBLIC_KEY, { publicKey: DEMO_SCREEN_PUBLIC_KEY, label: 'Car screen', createdAt: Date.now() / 1000, permissions: READ_PERMISSIONS })
  }
  get connected() {
    return !this.poweredOff && this.clock() >= this.offlineUntil && this.peers.has(this.options.publicKey)
  }
  private wallSeconds() {
    return Math.floor((this.wallStartMs + (this.clock() - this.startedAt)) / 1000)
  }
  /** The demo program simulates a drive while DemoDriving is on. */
  get driving() {
    return !!this.installed && this.params.DemoDriving === true
  }
  private calibrated() {
    return Math.floor(this.calibrationProgress / 300)
  }
  /** The demo program engages while driving, like a real program that sets the busy lock. */
  busy() {
    return this.driving && this.connected && this.params.OpenpilotEnabledToggle === true && this.setup().complete && this.calibrated() === 100 ? 'engaged' : null
  }
  private notBusy() {
    const busy = this.busy()
    if (busy) throw new DeviceRpcError(`Device is busy: ${busy}`, DEVICE_BUSY, { reason: busy })
  }
  addPeer(publicKey: string, label = 'Demo app') {
    this.peers.set(publicKey, { publicKey, label, createdAt: Date.now() / 1000, permissions: FULL_PERMISSIONS })
  }
  private parked() {
    if (this.driving) throw new Error('Turn DemoDriving off in Settings > Developer > Parameters first.')
  }
  private setup() {
    const termsAccepted = this.params.HasAcceptedTerms === 'demo',
      trainingCompleted = this.params.CompletedTrainingVersion === 'demo'
    return { termsVersion: 'demo', trainingVersion: 'demo', termsAccepted, trainingCompleted, complete: termsAccepted && trainingCompleted }
  }
  /** The drive time in seconds. The live video and the device position follow it. */
  drivenSeconds() {
    this.advance()
    return this.driveTime
  }
  private advance() {
    const now = this.clock()
    if (this.driving && this.connected) {
      this.calibrationProgress = Math.min(30000, this.calibrationProgress + Math.max(0, now - this.calibrationTick))
      this.driveTime += Math.max(0, now - this.driveTick) / 1000
    }
    this.calibrationTick = this.driveTick = now
    if (this.calibrationProgress === 30000 && this.params.CalibrationParams === null) this.params.CalibrationParams = 'demo-calibration'
    if (!this.update) return
    const elapsed = (this.clock() - this.update.since) / 1000
    if (this.update.phase === 'checking' && elapsed >= 1) {
      Object.assign(this.softwareUpdate, {
        UpdaterState: 'idle',
        UpdaterFetchAvailable: true,
        UpdaterLastFetchTime: Date.now() / 1000,
        UpdaterNewDescription: `${UPDATE.version} / ${this.branch} / ${UPDATE.commit} / ${UPDATE.date}`,
        UpdaterNewReleaseNotes: 'Demo software update\n\nImproved navigation and device controls.',
      })
      this.update = undefined
    } else if (this.update.phase === 'downloading') {
      this.softwareUpdate.UpdaterProgress = Math.min(100, Math.floor(elapsed * 20))
      if (elapsed >= 5) {
        Object.assign(this.softwareUpdate, { UpdaterState: 'idle', UpdateAvailable: true, UpdaterFetchAvailable: false })
        this.update = undefined
      }
    }
  }
  /** Program params: every value except the VamOS settings. */
  private values() {
    this.advance()
    const params = Object.fromEntries(Object.entries(this.params).filter(([name]) => !AGENT_PARAMS.includes(name)))
    return {
      ...params,
      ...this.softwareUpdate,
      DongleId: DEMO_DEVICE_PUBLIC_KEY,
      HardwareSerial: 'ASIUS-DEMO-V1',
      IsOnroad: this.driving,
      IsOffroad: !this.driving,
      CarDetected: true,
      NavDestination: this.navigation.destination ?? null,
      UpdaterTargetBranch: this.branch,
      UpdaterCurrentDescription: this.description(),
    }
  }
  /** openpilot's description of the installed build: version / branch / commit / date. */
  private description() {
    return `${this.build.version} / ${this.branch} / ${this.build.commit} / ${this.build.date}`
  }
    /** VamOS settings, like the agent's getSettings. */
  private settings(): DeviceSettings {
    const value = (name: string) => (this.params[name] ?? null) as never
    return {
      ApiHost: typeof this.params.ApiHost === 'string' ? this.params.ApiHost : 'https://api.asius.ai',
      AppTerminalEnabled: this.params.AppTerminalEnabled === true,
      DeviceName: this.name,
      GithubSshKeys: value('GithubSshKeys') || null,
      GithubUsername: value('GithubUsername') || null,
      PhysicalPasswordLogin: this.params.PhysicalPasswordLogin !== false,
      SshEnabled: this.params.SshEnabled === true,
    }
  }
  /** Agent part of the live state. Program keys exist only while the demo program is installed. */
  snapshot(): Record<string, any> {
    this.advance()
    const now = this.clock()
    const sampledAt = (now - this.bootAt) / 1000
    const agent = {
      ts: Date.now() / 1000,
      bootId: `demo-${this.bootAt}`,
      sampledAt,
      deviceName: this.name,
      os: { version: OS_VERSION },
      osUpdate: null,
      settings: Object.fromEntries(LIVE_SETTINGS.map((key) => [key, this.settings()[key]])),
      stack: this.installed ? { ...this.installed, name: DEMO_PROGRAM, version: this.build.version } : null,
      busy: this.busy(),
      authorizedPeers: [...this.peers.keys()],
    }
    if (!this.installed) return agent
    return { ...this.programSnapshot(now, sampledAt), ...agent }
  }
  private programSnapshot(now: number, sampledAt: number) {
    const elapsed = Math.max(0, (now - this.startedAt) / 1000)
    const driving = this.driving && this.connected
    const nav = this.navigation.tick(driving, demoPosition(this.driveTime))
    const warning = driving && elapsed % 60 >= 35 && elapsed % 60 < 39
    const speed = driving ? nav.gps.speed : 0
    const power = 8.7 + 0.5 * Math.sin(elapsed / 3) + 0.2 * Math.sin(elapsed / 1.2)
    const voltage = (driving ? 13.8 : 12.4) + 0.15 * Math.sin(elapsed / 7)
    const temperature = 49 + 2 * Math.sin(elapsed / 23)
    const calibrated = this.calibrated()
    const calibration = { calStatus: calibrated >= 100 ? 'calibrated' : 'uncalibrated', calPerc: calibrated, rpyCalib: [0.01, -0.02, 0.015], height: [1.22] }
    const enabled = driving && this.params.OpenpilotEnabledToggle === true && this.setup().complete && calibrated === 100
    return {
      dongleId: DEMO_DEVICE_PUBLIC_KEY,
      serial: 'ASIUS-DEMO-V1',
      version: { fork: 'openpilot', version: this.build.version, branch: this.branch, commit: this.build.commit, remote: DEMO_SOFTWARE_URL },
      params: this.values(),
      softwareUpdate: { ...this.softwareUpdate, UpdaterTargetBranch: this.branch, UpdaterCurrentDescription: this.description() },
      onboarding: this.setup(),
      navigation: this.navigation.state(),
      savedCalibration: !driving && calibrated === 100 ? calibration : null,
      car: { brand: 'tesla', fingerprint: 'TESLA_MODEL_3' },
      services: {
        gpsLocation: { horizontalAccuracy: 5.5, ...nav.gps, unixTimestampMillis: Date.now(), sampleMonoTime: sampledAt, connected: true, hasFix: true, source: 'external' },
        navInstruction: nav.instruction,
        deviceState: {
          started: driving,
          usbState: { connected: true },
          deviceType: 'asius-v0',
          // Live state carries capnp enum names, like the device's to_dict().
          networkType: this.wifi ? 'wifi' : 'none',
          networkMetered: this.metered,
          powerDrawW: power,
          memoryUsagePercent: 36 + 1.5 * Math.sin(elapsed / 13),
          uptime: this.uptimeOffset + Math.floor((this.clock() - this.bootAt) / 1000),
          thermalStatus: 'green',
          freeSpacePercent: 76,
          cpuTempC: [temperature - 1, temperature, temperature - 2, temperature - 3],
          gpuTempC: [temperature - 4, temperature - 3],
          memoryTempC: temperature - 5,
        },
        peripheralState: { voltage: voltage * 1000, current: (power / voltage) * 1000, pandaType: 1 },
        selfdriveState: {
          enabled,
          active: enabled,
          state: enabled ? 'enabled' : 'disabled',
          engageable: calibrated === 100,
          alertText1: warning ? 'Pay attention' : '',
          alertText2: warning ? 'Driver distracted' : '',
          alertStatus: warning ? 'userPrompt' : 'normal',
          alertSize: warning ? 'mid' : 'none',
        },
        // Driver monitoring runs while driving or in the driver view of the cabin check.
        driverMonitoringState:
          driving || this.driverViewSince !== undefined
            ? {
                activePolicy: 'vision',
                isRHD: false,
                visionPolicyState: { faceDetected: driving || now - this.driverViewSince! >= FACE_DELAY, isDistracted: warning, awarenessPercent: warning ? 85 : 100, pose: { pitch: -0.08, yaw: Math.sin(elapsed / 3) * 0.12 } },
              }
            : undefined,
        carState: {
          vEgo: speed,
          vEgoCluster: speed > 0 ? speed + 0.3 : 0,
          gearShifter: driving ? 'drive' : 'park',
          canValid: true,
          cruiseState: { enabled, speed: 55 / 3.6 },
          vCruiseCluster: 55,
          carName: 'tesla',
          carFingerprint: 'TESLA_MODEL_3',
        },
        carParams: { carName: 'tesla', carFingerprint: 'TESLA_MODEL_3', notCar: false },
        extrinsicsCalibration: driving ? calibration : undefined,
        onroadEvents: [],
        managerState: { processes: [{ name: 'ui', running: true, shouldBeRunning: true }] },
      },
      offroadAlerts: [],
    }
  }
  private network() {
    return {
      networkType: this.wifi ? 'wifi' : 'none',
      metered: this.metered ? 'metered' : 'default',
      wifi: { ssid: this.wifi || null, status: this.wifi ? 'connected' : 'disconnected' },
      networks: this.networks.map((ssid, index) => {
        const saved = this.savedNetworks.has(ssid)
        return { ssid, strength: 92 - index * 12, secured: true, saved, connected: this.wifi === ssid, connecting: false, passwordRequired: !saved }
      }),
      operation: this.networkOperation ?? { action: '', ssid: '', state: 'idle', error: '', updatedAt: 0 },
      localIp: this.wifi ? '192.168.1.42' : '',
      localIps: this.wifi ? [{ interface: 'wlan0', address: '192.168.1.42' }] : [],
    }
  }
  /** Removes the stack and its state, like the agent's uninstallStack. */
  private uninstall() {
    this.installed = null
    this.softwareUpdate = defaultUpdater()
    this.update = undefined
    this.upload = undefined
    this.navigation.reset()
  }
  private reboot() {
    this.uptimeOffset = 0
    this.bootAt = this.clock()
    this.offlineUntil = this.clock() + 1500
    this.params.AppTerminalEnabled = false
    this.params.DoReboot = false
    this.params.OnroadCycleRequested = false
    this.params.IsDriverViewEnabled = false
    this.driverViewSince = undefined
    this.navigation.reset()
    this.timeChallenge = undefined
    if (this.terminal) this.options.emit('terminal', { action: 'closed', sessionId: this.terminal.id, exitCode: 0 })
    this.terminal = undefined
  }
  private save(name: string, value: unknown): string | undefined {
    if (!Object.hasOwn(this.params, name) && name !== 'UpdaterTargetBranch') return 'Unknown or managed parameter'
    if (protectedParams.has(name) || /^(AppAuthorized|StorageUploadState|AsiusIdentity)/.test(name)) return 'This parameter is protected'
    if (AGENT_PARAMS.includes(name)) return 'Unknown or managed parameter'
    if (restricted.has(name) && this.driving) return 'Turn DemoDriving off before changing this parameter'
    if (name === 'LongitudinalPersonality' && value !== null && ![0, 1, 2].includes(value as number)) return 'Invalid driving personality'
    const initial = defaults() as Record<string, unknown>
    if (value !== null && typeof initial[name] === 'boolean' && typeof value !== 'boolean') return 'Expected a boolean'
    this.advance()
    if (name === 'DemoDriving') this.navigation.tick(this.driving)
    this.params[name] = value === null ? (initial[name] ?? null) : value
    if (name === 'CalibrationParams' && value === null) {
      this.params.CalibrationParams = null
      this.calibrationProgress = 0
    }
    if (name === 'UpdaterTargetBranch' && typeof value === 'string') this.branch = value
    if (name === 'IsDriverViewEnabled') this.driverViewSince = this.params.IsDriverViewEnabled === true ? (this.driverViewSince ?? this.clock()) : undefined
    if (name === 'DoReboot' && value === true) this.reboot()
    if (name === 'DoShutdown' && value === true) {
      this.poweredOff = true
      this.params.DoShutdown = false
    }
    this.options.changed()
  }
  resume() {
    if (this.poweredOff) {
      this.poweredOff = false
      this.reboot()
    }
  }
  async call(method: string, raw?: unknown): Promise<unknown> {
    if (!this.connected) throw new Error('Demo device is offline. Reconnect to power it on.')
    if (!Object.hasOwn(DEVICE_METHODS, method)) throw new Error(`Unknown device method: ${method}`)
    if (!AGENT_METHODS.includes(method) && !this.installed) throw new DeviceRpcError('Method not available: no program provides it', METHOD_NOT_AVAILABLE)
    const schema = DEVICE_METHODS[method as DeviceMethod]
    const params = schema.params.parse(raw)
    const result = await this.dispatch(method as DeviceMethod, params as any)
    return schema.result.parse(result)
  }
  private async dispatch(method: DeviceMethod, p: any): Promise<unknown> {
    switch (method) {
      case 'echo':
        return p.message
      case 'getCapabilities':
        return { permissions: FULL_PERMISSIONS, os: { version: OS_VERSION, methods: AGENT_METHODS }, stack: this.installed ? { ...this.installed, name: DEMO_PROGRAM, version: this.build.version, methods: STACK_METHODS } : null }
      case 'installStack': {
        if (this.installed) throw new Error('A stack is already installed. Uninstall it first.')
        if (this.installing) throw new Error('An installation is already running')
        const url = repositoryUrl(p.url)
        this.installing = true
        try {
          await new Promise((resolve) => setTimeout(resolve, this.options.installDelay ?? 2000))
        } finally {
          this.installing = false
        }
        if (/no-launch/i.test(url)) throw new Error('The repository has no launch.sh in its root folder')
        this.installed = { url, branch: p.branch ?? null, path: installPath(url), installedAt: Math.floor(Date.now() / 1000) }
        this.build = RELEASE
        this.branch = p.branch ?? 'master'
        this.options.changed()
        return this.installed
      }
      case 'getStackBranches': {
        const url = repositoryUrl(p.url)
        await new Promise((resolve) => setTimeout(resolve, this.options.branchDelay ?? 900))
        if (url.replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase() !== DEMO_SOFTWARE_URL) throw new Error('Cannot read the repository: remote: Repository not found. The demo device can read only asiusai/openpilot.')
        return { url: DEMO_SOFTWARE_URL, default: DEMO_BRANCHES[0], branches: DEMO_BRANCHES }
      }
      case 'uninstallStack':
        this.notBusy()
        if (!this.installed) throw new Error('No stack is installed')
        {
          const removed = this.installed.path ?? null
          this.uninstall()
          this.options.changed()
          return { removed }
        }
      case 'getParams': {
        const values = this.values() as Record<string, unknown>
        const names = p?.names as string[] | undefined
        if (!names) {
          const readBlocked = new Set(['DongleId', 'HardwareSerial', 'IsOffroad'])
          return Object.fromEntries(Object.entries(values).filter(([name]) => !AGENT_PARAMS.includes(name) && !readBlocked.has(name)))
        }
        return Object.fromEntries(names.filter((name: string) => !AGENT_PARAMS.includes(name)).map((name: string) => [name, values[name] ?? null]))
      }
      case 'getSettings': {
        const settings = this.settings()
        return Object.fromEntries(((p?.names as (keyof DeviceSettings)[] | undefined) ?? (Object.keys(settings) as (keyof DeviceSettings)[])).map((name) => [name, settings[name]]))
      }
      case 'setSettings': {
        const entries = Object.entries(p.settings as Record<string, boolean | null>)
        if (!entries.length) throw new Error('No settings given')
        if (entries.some(([name]) => !WRITABLE_SETTINGS.includes(name))) throw new DeviceRpcError('Invalid params', INVALID_PARAMS)
        if (entries.some(([name]) => busyLocked.has(name))) this.notBusy()
        const initial = defaults() as Record<string, unknown>
        for (const [name, value] of entries) this.params[name] = value ?? initial[name]
        this.options.changed()
        const settings = this.settings()
        return Object.fromEntries(entries.map(([name]) => [name, settings[name as keyof DeviceSettings]]))
      }
      case 'setParams': {
        // All or nothing, like the openpilot program: check every key before the first write.
        const entries = Object.entries(p.params as Record<string, unknown>)
        const blocked = entries.filter(([name]) => !Object.hasOwn(this.params, name) && name !== 'UpdaterTargetBranch').map(([name]) => name)
        if (blocked.length) throw new Error(`Unknown or managed params: ${blocked.join(', ')}`)
        for (const [name, value] of entries) {
          const error = this.save(name, value)
          if (error) throw new Error(`${name}: ${error}`)
        }
        return null
      }
      case 'setDeviceName': {
        const name = p.name.trim()
        if (!name || name.length > 40 || [...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error('Use 1-40 printable characters')
        this.name = name
        this.options.changed()
        return { name }
      }
      case 'getMessage': {
        const services = this.snapshot().services as Record<string, unknown>
        if (!(p.service in services) || services[p.service] === undefined) throw new Error('Service is unavailable')
        return { valid: true, logMonoTime: Math.floor(this.clock() * 1e6), [p.service]: services[p.service] }
      }
      case 'getTimeChallenge': {
        this.timeChallenge = { value: crypto.randomUUID(), expires: this.clock() + 5000 }
        return { challenge: this.timeChallenge.value }
      }
      case 'syncTime': {
        const valid = this.timeChallenge && this.timeChallenge.value === p.challenge && this.timeChallenge.expires > this.clock()
        this.timeChallenge = undefined
        if (!valid) throw new Error('Time challenge expired or was already used')
        return { accepted: true, correction: 'none' }
      }
      case 'getNetworkState':
        return this.network()
      case 'connectNetwork': {
        if (!p.ssid.trim() || p.ssid.length > 32) throw new Error('Invalid Wi-Fi name')
        if (!this.savedNetworks.has(p.ssid) && (p.password?.length ?? 0) < 8) throw new Error('Enter a Wi-Fi password with at least eight characters')
        if (!this.networks.includes(p.ssid)) this.networks.push(p.ssid)
        this.savedNetworks.add(p.ssid)
        this.wifi = p.ssid
        break
      }
      case 'disconnectNetwork':
        if (!p?.ssid || p.ssid === this.wifi) this.wifi = ''
        break
      case 'forgetNetwork':
        this.savedNetworks.delete(p.ssid)
        if (this.wifi === p.ssid) this.wifi = ''
        break
      case 'setNetworkMetered':
        if (!this.wifi) throw new Error('No Wi-Fi network is connected')
        this.metered = p.metered === 'metered'
        break
      case 'setGithubUsername': {
        this.notBusy()
        if (p.username && !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(p.username)) throw new Error('Invalid GitHub username')
        this.params.GithubUsername = p.username || null
        this.params.GithubSshKeys = p.username ? 'Demo SSH key configured. No real device access.' : null
        this.options.changed()
        return { username: p.username || null }
      }
      case 'getAuthorizedPeers': {
        const now = this.wallSeconds()
        return { peers: [...this.peers.values()].filter((peer) => !peer.expiresAt || now < peer.expiresAt) }
      }
      case 'setAuthorizedPeer': {
        const now = this.wallSeconds()
        if (p.expiresAt !== undefined && p.expiresAt !== null && p.expiresAt <= now) throw new Error('Expiry must be in the future')
        const hasOtherPermanentWrite = (exclude: string) =>
          [...this.peers.values()].some((peer) => peer.publicKey !== exclude && peer.permissions.write && !peer.expiresAt)
        if (p.storagePublicKey !== undefined || p.label !== undefined) {
          if (!p.storagePublicKey || !p.label) throw new Error('Adding a peer requires storagePublicKey and label')
          if (p.permissions.read) this.notBusy()
          const existing = this.peers.get(p.publicKey)
          const nextExpiresAt = p.expiresAt ?? null
          if (existing?.permissions.write && !existing.expiresAt && (!p.permissions.write || nextExpiresAt !== null) && !hasOtherPermanentWrite(p.publicKey)) {
            throw new Error('Keep at least one app with permanent full access')
          }
          const peer: Peer = {
            publicKey: p.publicKey,
            label: p.label,
            createdAt: existing?.createdAt ?? now,
            ...(nextExpiresAt !== null ? { expiresAt: nextExpiresAt } : {}),
            permissions: p.permissions,
          }
          this.peers.set(p.publicKey, peer)
          this.options.changed()
          return peer
        }
        this.notBusy()
        const peer = this.peers.get(p.publicKey)
        if (!peer || (peer.expiresAt && now >= peer.expiresAt)) throw new Error('This app is not authorized')
        const nextExpiresAt = p.expiresAt === undefined ? (peer.expiresAt ?? null) : p.expiresAt
        if ((!p.permissions.write || nextExpiresAt !== null) && !hasOtherPermanentWrite(p.publicKey)) {
          throw new Error('Keep at least one app with permanent full access')
        }
        peer.permissions = p.permissions
        if (nextExpiresAt !== null) peer.expiresAt = nextExpiresAt
        else delete peer.expiresAt
        this.options.changed()
        return peer
      }
      case 'removeAuthorizedPeer': {
        const removed = this.peers.delete(p.publicKey)
        this.options.changed()
        return { removed }
      }
      case 'getPairingUrl': {
        this.notBusy()
        // This namespace opens another local demo only. It is never accepted as real device authorization.
        return `https://app.asius.ai/pair#token=${encodeURIComponent(createDemoInvitation())}`
      }
      case 'setStorageHost': {
        this.parked()
        if (p.terms) throw new Error('The local demo does not register with hosted services')
        if (p.storage) {
          const url = new URL(p.storage)
          if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid service origin')
        }
        this.params.StorageHost = p.storage
        this.params.StorageUploadEnabled = !!p.storage
        return { storage: p.storage.replace(/\/$/, '') }
      }
      case 'getOnboarding':
        return structuredClone(DEMO_ONBOARDING)
      case 'setOnboarding': {
        this.parked()
        const onboarding = p.onboarding
        if (onboarding === null || onboarding === undefined) {
          this.params.HasAcceptedTerms = '0'
          this.params.CompletedTrainingVersion = '0'
          this.options.changed()
          return this.setup()
        }
        if (onboarding.termsVersion === undefined && onboarding.trainingVersion === undefined) throw new Error('Provide termsVersion or trainingVersion')
        if (onboarding.termsVersion !== undefined) {
          if (onboarding.termsVersion !== 'demo') throw new Error('Terms version changed')
          this.params.HasAcceptedTerms = 'demo'
        }
        if (onboarding.trainingVersion !== undefined) {
          if (!this.setup().termsAccepted || onboarding.trainingVersion !== 'demo') throw new Error('Accept the current terms first')
          if (typeof onboarding.recordFront !== 'boolean') throw new Error('recordFront is required with trainingVersion')
          Object.assign(this.params, { CompletedTrainingVersion: 'demo', RecordFront: onboarding.recordFront })
        }
        this.options.changed()
        return this.setup()
      }
      case 'checkSoftwareUpdate':
      case 'downloadSoftwareUpdate':
      case 'setUpdateBranch': {
        this.parked()
        if (!this.wifi) throw new Error('Connect the demo device to Wi-Fi first')
        if (this.update) throw new Error('A software operation is already running')
        if (method === 'setUpdateBranch') {
          if (!['master', 'staging'].includes(p.branch)) throw new Error('Unknown update branch')
          this.branch = p.branch
        }
        const phase = method === 'downloadSoftwareUpdate' ? 'downloading' : 'checking'
        this.update = { phase, since: this.clock() }
        this.softwareUpdate.UpdaterState = phase
        this.softwareUpdate.UpdaterProgress = 0
        this.options.changed()
        return null
      }
      case 'factoryReset':
        this.notBusy()
        this.uninstall()
        this.networkOperation = undefined
        this.metered = false
        this.upload = undefined
        this.navigation.recent = []
        this.peers.clear()
        Object.assign(this.params, defaults(), { DemoDriving: false, HasAcceptedTerms: '0', CompletedTrainingVersion: '0', CalibrationParams: null })
        this.calibrationProgress = 0
        this.name = 'Asius v0'
        this.installed = null
        this.wifi = ''
        this.savedNetworks.clear()
        // A reset erases the recordings on the device. Uploaded files stay in storage.
        this.recordings = false
        this.reboot()
        this.options.changed()
        return null
      case 'installSoftwareUpdate':
        this.parked()
        this.advance()
        if (!this.softwareUpdate.UpdateAvailable) throw new Error('Download the update first')
        this.build = UPDATE
        Object.assign(this.softwareUpdate, { UpdateAvailable: false, LastUpdateTime: Date.now() / 1000 })
        this.reboot()
        this.options.changed()
        return null
      case 'prepareLive':
        return { mode: 'internet', expiresAt: Date.now() + 60000, iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] }
      case 'startStream':
        return this.options.stream(p)
      case 'searchNavigation':
        return this.navigation.search(p)
      case 'retrieveNavigationLocation':
        return this.navigation.retrieve(p)
      case 'previewNavigation':
        return this.navigation.preview(p)
      case 'getNavigationRoute':
        return this.navigation.chunk(p.revision, p.offset, p.preview)
      case 'getRecentNavigationDestinations':
        return structuredClone(this.navigation.recent)
      case 'setNavigationDestination':
        if (p.destination === null || p.destination === undefined) {
          this.navigation.stop()
        } else {
          await this.navigation.navigate(p.destination)
        }
        this.options.changed()
        return null
      case 'claimHttpRequest':
        return { accepted: false }
      case 'sendHttpResponse':
        if (p.cancel) return { cancelled: true }
        throw new Error('No proxy request is pending')
      case 'requestRouteUpload': {
        // Like the openpilot program: paths name segment files on the device (<route>--<segment>/<file>).
        if (!this.params.StorageUploadEnabled) throw new Error('Device storage uploads are disabled')
        const paths = [...new Set<string>(p.paths)]
        if (!paths.length || paths.length > 256) throw new Error('request between 1 and 256 recording files')
        const stored = (path: string) => {
          const [, route, segment, name] = /^([0-9a-f]{8}--[0-9a-f]{10})--(\d+)\/([a-z]+\.(?:mp4|zst))$/.exec(path) ?? []
          if (!route) throw new Error('invalid recording path')
          const file = demoRecording.files.find((file) => file.path === `recordings/${route}/files/${segment}/${name}`)
          if (!file || !this.recordings || this.options.cloud.deleted) throw new Error('recording is unavailable')
          return file.path
        }
        const requested = new Map(paths.map((path) => [path, stored(path)]))
        const uploaded = this.options.cloud.uploaded
        const queued = paths.filter((path) => !uploaded.has(requested.get(path)!))
        if (queued.length) this.upload = { paths: [...new Set([...(this.upload?.paths ?? []), ...queued.map((path) => requested.get(path)!)])], since: this.upload?.since ?? this.clock() }
        return { queued, uploaded: paths.filter((path) => uploaded.has(requested.get(path)!)) }
      }
      case 'getRouteUploadProgress': {
        if (!this.upload?.paths.length) return null
        const progress = Math.min(1, (this.clock() - this.upload.since) / 3000)
        const total = demoRecording.files.find((file) => file.path === this.upload!.paths[0])?.storedLength ?? 1
        const result = { path: this.upload.paths[0], sent: Math.floor(progress * total), total, updated: this.clock() / 1000 }
        if (progress === 1) {
          this.upload.paths.forEach((path) => this.options.cloud.uploaded.add(path))
          this.upload = undefined
        }
        return result
      }
      default:
        throw new Error(`Demo method is not implemented: ${method}`)
    }
    this.networkOperation = { action: method.replace('Network', ''), ssid: p?.ssid ?? '', state: 'succeeded', error: '', updatedAt: Date.now() / 1000 }
    this.options.changed()
    return null
  }
  /** The hostname VamOS sets from the device name (agent device_name.device_hostname). */
  private hostname() {
    return this.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '') || 'asius-v0'
  }
  /** The VamOS owner prompt: bold green user@host, bold blue directory (/home/vamos/.bashrc). */
  private prompt() {
    return `\x1b[01;32mvamos@${this.hostname()}\x1b[00m:\x1b[01;34m/data\x1b[00m$ `
  }
  event(name: string, payload: unknown) {
    if (!this.connected) throw new Error('Demo device is offline')
    if (name !== 'terminal' || !payload || typeof payload !== 'object') throw new Error('Unknown demo event')
    const p = payload as { action: string; sessionId: string; data?: string }
    const send = (action: string, extra: object = {}) => this.options.emit('terminal', { action, sessionId: p.sessionId, ...extra })
    if (!/^[\w-]{1,64}$/.test(p.sessionId)) throw new Error('Invalid terminal session')
    if (p.action === 'open') {
      if (!this.params.AppTerminalEnabled) this.notBusy()
      this.params.AppTerminalEnabled = true
      this.terminal = { id: p.sessionId, input: '' }
      send('opened')
      // The real app terminal is the owner's login shell (sudo -u vamos -i): no banner, it starts in /data.
      send('data', { data: toBase64(new TextEncoder().encode(this.prompt())) })
      this.options.changed()
      return true
    }
    if (this.terminal?.id !== p.sessionId) throw new Error('Terminal session is closed')
    if (p.action === 'close') {
      this.terminal = undefined
      send('close', { exitCode: 0 })
      return true
    }
    if (p.action === 'resize' || p.action === 'ack' || p.action === 'ping') return true
    if (p.action !== 'data' || !p.data) throw new Error('Invalid terminal action')
    const bytes = fromBase64(p.data)
    const input = new TextDecoder().decode(bytes)
    if (input.length + this.terminal.input.length > 16384) throw new Error('Terminal input is too large')
    send('ack', { bytes: bytes.length })
    for (const char of input) {
      if (!this.terminal) return true
      if (char === '\r' || char === '\n') {
        const line = this.terminal.input.trim()
        this.terminal.input = ''
        if (line === 'exit') {
          this.terminal = undefined
          send('close', { exitCode: 0 })
          return true
        }
        let output = ''
        if (line === 'help') output = 'Simulated commands: pwd, whoami, hostname, uname -a, uptime, ls, echo TEXT, cat /data/params/d/NAME, params get NAME, params put NAME JSON, exit'
        else if (line === 'pwd') output = '/data'
        else if (line === 'whoami') output = 'vamos'
        else if (line === 'hostname') output = this.hostname()
        else if (line === 'uname -a') output = `Linux ${this.hostname()} 7.2.7-vamos #325 SMP PREEMPT Mon Dec 14 20:18:31 UTC 2026 aarch64 GNU/Linux`
        else if (line === 'uptime') {
          const now = new Date(this.clock())
          const minutes = Math.max(1, Math.floor((this.clock() - this.bootAt) / 60_000))
          output = ` ${now.toTimeString().slice(0, 8)} up ${minutes} min,  1 user,  load average: 0.42, 0.31, 0.18`
        } else if (line === 'ls') output = ['launch.sh', ...['media', 'openpilot', 'params', 'vamos'].map((name) => `\x1b[01;34m${name}\x1b[0m`)].join('  ')
        else if (line === 'ls /data/params/d') output = Object.keys(this.values()).join('  ')
        else if (line.startsWith('echo ')) output = line.slice(5)
        else if (/^(params get |cat \/data\/params\/d\/)/.test(line)) {
          const name = line.replace(/^(params get |cat \/data\/params\/d\/)/, '')
          output = JSON.stringify((this.values() as Record<string, unknown>)[name] ?? null)
        } else if (line.startsWith('params put ')) {
          const match = /^params put (\w+) (.+)$/.exec(line)
          try {
            if (!match) throw new Error('Use params put NAME JSON')
            output = this.save(match[1], JSON.parse(match[2])) ?? ''
          } catch (error) {
            output = String(error)
          }
        } else if (line) output = `-bash: ${line.split(' ')[0]}: command not found`
        send('data', { data: toBase64(new TextEncoder().encode(`\r\n${output}${output ? '\r\n' : ''}${this.prompt()}`)) })
      } else if (char === '\x7f' || char === '\b') {
        this.terminal.input = this.terminal.input.slice(0, -1)
        send('data', { data: toBase64(new TextEncoder().encode('\b \b')) })
      } else if (char >= ' ') {
        this.terminal.input += char
        send('data', { data: toBase64(new TextEncoder().encode(char)) })
      }
    }
    return true
  }
}
