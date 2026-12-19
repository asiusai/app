import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChooseSoftware, branchErrorMessage, defaultBranchFor, installErrorMessage, validRepository } from './software-install.tsx'
import { SetupWifi } from './setup-wifi.tsx'
import { DEVICE_BUSY, DeviceRpcError, METHOD_NOT_AVAILABLE } from './device-errors.ts'
import type { NetworkState } from './device-methods.ts'

const branches = async () => ({ url: 'https://github.com/asiusai/openpilot', default: 'master', branches: ['master', 'release'] })
const render = (props: Partial<Parameters<typeof ChooseSoftware>[0]> = {}) => renderToStaticMarkup(<ChooseSoftware connected install={async () => undefined} branches={branches} onInstalled={() => {}} {...props} />)
const renderWifi = (options: { status?: string; relayDeviceConnected?: boolean; networkState?: NetworkState } = {}) =>
  renderToStaticMarkup(
    <SetupWifi
      onContinue={() => {}}
      session={{
        status: options.status ?? 'connected',
        relayDeviceConnected: options.relayDeviceConnected ?? false,
        deviceControlsDisabled: (options.status ?? 'connected') !== 'connected',
        settings: {
          copiedIp: false,
          copyNetworkIp: async () => undefined,
          networkAction: async () => true,
          networkBusy: '',
          networkError: '',
          networkIp: options.networkState?.localIp,
          networkName: options.networkState?.wifi?.ssid ?? undefined,
          networkState: options.networkState,
          networkStateError: '',
          refreshNetworkState: async () => undefined,
          setNetworkError: () => undefined,
          setNetworkStateError: () => undefined,
          wiredNetwork: options.networkState?.networkType === 'ethernet',
        } as unknown as Parameters<typeof SetupWifi>[0]['session']['settings'],
      }}
    />,
  )

test('repositories are GitHub owner/repository or https Git URLs, like the agent accepts', () => {
  for (const url of ['asiusai/openpilot', 'owner/repo.name', 'https://example.com/owner/repo.git', 'https://git.example.com:8443/group/sub/repo']) expect(validRepository(url)).toBe(true)
  for (const url of ['', 'openpilot', 'example.com/owner/repo', 'http://example.com/owner/repo', 'git@example.com:owner/repo.git', 'file:///data/repo', 'https://example.com', 'https://example.com/../x'])
    expect(validRepository(url)).toBe(false)
})

test('install and branch errors use error codes and show device messages as they are', () => {
  expect(installErrorMessage(new DeviceRpcError('Device is busy: engaged', DEVICE_BUSY, { reason: 'engaged' }))).toContain('busy (engaged)')
  expect(installErrorMessage(new DeviceRpcError('The repository has no launch.sh in its root folder', -32000))).toBe('The repository has no launch.sh in its root folder')
  expect(installErrorMessage(new DeviceRpcError('Method not available: no program provides it', METHOD_NOT_AVAILABLE))).toContain('Update VamOS')
  expect(branchErrorMessage(new DeviceRpcError('Cannot read the repository: fatal: repository not found', -32000))).toBe('Cannot read the repository: fatal: repository not found')
  expect(branchErrorMessage(new DeviceRpcError('x', METHOD_NOT_AVAILABLE))).toContain('Update VamOS')
})

test('Choose software prefers release for default openpilot and keeps Git default for other repositories', () => {
  const sample = { url: 'https://github.com/asiusai/openpilot', default: 'master', branches: ['master', 'release'] }
  expect(defaultBranchFor('default', sample)).toBe('release')
  expect(defaultBranchFor('other', sample)).toBe('master')
  expect(defaultBranchFor('default', { ...sample, branches: ['master', 'dev'] })).toBe('master')
})

test('Choose software selects asiusai/openpilot first and waits for its branches before Install', () => {
  const html = render()
  expect(html).toContain('Choose software')
  expect(html).toMatch(/<input[^>]*name="software-source"[^>]*checked=""/)
  expect(html).toContain('asiusai/openpilot')
  expect(html).toContain('Other Git repository')
  expect(html).not.toContain('id="software-url"')
  expect(html).toContain('Reading branches…')
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Install openpilot/)
  expect(render({ connected: false })).toContain('Connect to the device to read branches')
})

test('Choose software shows device progress and a reported failure with retry', () => {
  const installing = render({ progress: { state: 'installing', url: 'https://example.com/owner/repo.git', branch: 'main' } })
  expect(installing).toContain('Installing…')
  expect(installing).toContain('owner/repo')
  expect(installing).toContain('main')
  expect(installing).not.toContain('name="software-source"')
  const failed = render({ progress: { state: 'failed', url: 'https://example.com/owner/repo.git', error: 'no launch.sh in repository root' } })
  expect(failed).toContain('Installation failed')
  expect(failed).toContain('no launch.sh in repository root')
  expect(failed).toContain('Try again')
  expect(failed).toContain('Change software')
})

test('SetupWifi requires a connected online device and hides Network usage', () => {
  const wifiState: NetworkState = {
    networkType: 'wifi',
    metered: 'default',
    wifi: { ssid: 'Garage', status: 'connected' },
    networks: [{ ssid: 'Garage', strength: 80, secured: true, passwordRequired: false, saved: true, connected: true, connecting: false }],
    operation: { action: '', ssid: '', state: 'idle', error: '', updatedAt: 0 },
    localIp: '192.168.1.20',
    localIps: [{ interface: 'wlan0', address: '192.168.1.20' }],
  }
  const waiting = renderWifi({ networkState: { ...wifiState, networkType: 'none', wifi: { ssid: null, status: 'disconnected' }, networks: [] } })
  expect(waiting).toContain('Connect to Wi-Fi')
  expect(waiting).toContain('Step 1 of 2')
  expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*>Waiting for internet…/)
  expect(waiting).not.toContain('Network usage')

  const online = renderWifi({ networkState: wifiState })
  expect(online).toContain('Garage')
  expect(online).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Continue/)
  expect(online).not.toContain('Network usage')

  const disconnected = renderWifi({ status: 'disconnected', networkState: wifiState })
  expect(disconnected).toContain('Connect to the device to continue.')
  expect(disconnected).toMatch(/<button[^>]*disabled=""[^>]*>Waiting for device…/)
})
