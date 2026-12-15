import { expect, test } from 'bun:test'
import { deviceFeatures, hasDeviceMethod } from './device-capabilities.ts'
import { OPENPILOT_METHODS } from './openpilot-methods.ts'

const software = { url: 'https://example.com/owner/program.git', branch: 'main' }

test('device features stay off until a program registers their methods', () => {
  expect(deviceFeatures(undefined)).toMatchObject({ known: false, softwareInstalled: null, live: false, navigation: false, programSettings: false })
  const empty = deviceFeatures({ os: { version: '18.17' }, program: null, software: null })
  expect(empty).toMatchObject({ known: true, softwareInstalled: false, programRunning: false, drivingHome: false, updates: false, onboarding: false })
  const stopped = deviceFeatures({ os: { version: '18.17' }, program: null, software })
  expect(stopped).toMatchObject({ softwareInstalled: true, programRunning: false, live: false })
  const partial = deviceFeatures({ os: { version: '18.17' }, program: { name: 'tool', methods: ['getParams', 'saveParams'] }, software })
  expect(partial).toMatchObject({ programRunning: true, programSettings: true, parameters: false, live: false, navigation: false, drivingHome: false })
  const noPages = deviceFeatures({ os: { version: '18.17' }, program: { name: 'tool', methods: ['acceptTerms', 'completeTraining', 'resetOnboarding'] }, software })
  expect(noPages.onboarding).toBe(false)
  const full = deviceFeatures({ os: { version: '18.17' }, program: { name: 'openpilot', methods: Object.keys(OPENPILOT_METHODS) }, software })
  expect(Object.values(full).every((value) => value === true)).toBe(true)
})

test('agent methods are always available', () => {
  const capabilities = { os: { version: '18.17' }, program: { name: 'tool', methods: ['getMessage'] }, software }
  expect(hasDeviceMethod(undefined, 'getNetworkState')).toBe(true)
  expect(hasDeviceMethod(undefined, 'installSoftware')).toBe(true)
  // Service registration is device-level: the agent signs it without a program.
  expect(hasDeviceMethod(undefined, 'getServiceRegistration')).toBe(true)
  expect(hasDeviceMethod(undefined, 'getOnboarding')).toBe(false)
  expect(hasDeviceMethod(undefined, 'startStream')).toBe(false)
  expect(hasDeviceMethod(capabilities, 'getMessage')).toBe(true)
})
