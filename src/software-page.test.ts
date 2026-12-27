import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { deviceFeatures } from './device-capabilities.ts'
import { FULL_PERMISSIONS } from './device-methods.ts'
import { osUpdateText, SoftwareSettings } from './software-page.tsx'

const makeSession = (overrides: { softwareUpdate?: Record<string, unknown>; updateProgress?: number; osUpdate?: { state?: string | null; version?: string | null; progress?: number | null } | null } = {}) =>
  ({
    busyRestricted: false,
    deviceBusy: undefined,
    deviceControlsDisabled: false,
    deviceHome: {
      connected: true,
      osVersion: '18.21',
      osUpdate: overrides.osUpdate ?? null,
      stack: { url: 'https://github.com/asiusai/openpilot', branch: 'master', name: 'openpilot', version: '1.0.1' },
    },
    features: deviceFeatures({ permissions: FULL_PERMISSIONS, os: { version: '18.21', methods: [] }, stack: { name: 'openpilot', methods: ['checkSoftwareUpdate', 'downloadSoftwareUpdate', 'installSoftwareUpdate', 'setUpdateBranch'] } }),
    settings: {
      availableBranches: ['master'],
      softwareUpdate: overrides.softwareUpdate ?? { UpdaterState: 'idle' },
      softwareAction: async () => {},
      softwareBusy: '',
      softwareCommit: '73ae0ac',
      softwareCurrentBranch: 'master',
      softwareDownloadAvailable: false,
      softwareFailure: undefined,
      softwareNotice: undefined,
      softwareReleaseNotes: [],
      softwareTargetBranch: 'master',
      softwareUpdateAvailable: false,
      softwareVersion: '1.0.1',
      softwareWaitingForInternet: false,
      updateProgress: overrides.updateProgress,
    },
    callMethod: async () => null,
    forgetDevice: async () => {},
    refreshCapabilities: async () => {},
    setMode: () => {},
    to: 'device-1',
  }) as unknown as Parameters<typeof SoftwareSettings>[0]['session']

test('VamOS update states read as plain text, and a committed update shows nothing', () => {
  expect(osUpdateText({ state: 'writing', version: '18.19' })).toBe('Installing VamOS 18.19…')
  expect(osUpdateText({ state: 'verified', version: '18.19' })).toBe('VamOS 18.19 is installed but not active yet.')
  expect(osUpdateText({ state: 'ready', version: '18.19' })).toBe('VamOS 18.19 starts at the next restart.')
  expect(osUpdateText({ state: 'failed', version: null })).toBe('VamOS update failed to install.')
  expect(osUpdateText({ state: 'committed', version: '18.18' })).toBeUndefined()
})

test('Software update shows an indeterminate loading line instead of 0% when no percentage is reported', () => {
  const html = renderToStaticMarkup(createElement(SoftwareSettings, { session: makeSession({ softwareUpdate: { UpdaterState: 'downloading...', UpdaterProgress: null }, updateProgress: undefined }) }))
  expect(html).toContain('Updating software')
  expect(html).toContain('app-progress-indeterminate')
  expect(html).not.toContain('0%')
  expect(html).not.toContain('aria-valuenow')
})

test('Software update shows a determinate bar and percentage when real progress is reported', () => {
  const html = renderToStaticMarkup(createElement(SoftwareSettings, { session: makeSession({ softwareUpdate: { UpdaterState: 'downloading...', UpdaterProgress: 42 }, updateProgress: 42 }) }))
  expect(html).toContain('Updating software')
  expect(html).toContain('42%')
  expect(html).toContain('width:42%')
  expect(html).toContain('aria-valuenow="42"')
  expect(html).not.toContain('app-progress-indeterminate')
})

test('VamOS update shows an indeterminate loading line while writing at 0%', () => {
  const html = renderToStaticMarkup(createElement(SoftwareSettings, { session: makeSession({ osUpdate: { state: 'writing', version: '18.21', progress: 0 } }) }))
  expect(html).toContain('aria-label="VamOS update progress"')
  expect(html).toContain('app-progress-indeterminate')
  expect(html).not.toContain('aria-valuenow')
})
