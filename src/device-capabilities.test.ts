import { expect, test } from 'bun:test'
import { deviceFeatures, hasDeviceMethod } from './device-capabilities.ts'
import { AGENT_METHOD_SCHEMAS, DEVICE_METHODS } from './device-methods.ts'

const os = { version: '18.17', methods: Object.keys(AGENT_METHOD_SCHEMAS) }

const software = { url: 'https://example.com/owner/program.git', branch: 'main' }

test('device features stay off until a program registers their methods, while UI visibility keeps driving sections while unknown or starting', () => {
  expect(deviceFeatures(undefined)).toMatchObject({
    known: false,
    softwareInstalled: null,
    live: false,
    navigation: false,
    programSettings: false,
    show: { live: true, navigation: true, programSettings: true, parameters: true, telemetry: true, updates: true, drivingHome: true },
  })
  const empty = deviceFeatures({ os, program: null, software: null })
  expect(empty).toMatchObject({
    known: true,
    softwareInstalled: false,
    programRunning: false,
    drivingHome: false,
    updates: false,
    onboarding: false,
    show: { live: false, navigation: false, programSettings: false, parameters: false, telemetry: false, updates: false, drivingHome: false },
  })
  const stopped = deviceFeatures({ os, program: null, software })
  expect(stopped).toMatchObject({
    softwareInstalled: true,
    programRunning: false,
    live: false,
    show: { live: true, navigation: true, programSettings: true, parameters: true, telemetry: true, updates: true, drivingHome: true },
  })
  const partial = deviceFeatures({ os, program: { name: 'tool', methods: ['getParams', 'saveParams'] }, software })
  expect(partial).toMatchObject({
    programRunning: true,
    programSettings: true,
    parameters: false,
    live: false,
    navigation: false,
    drivingHome: false,
    show: { live: false, navigation: false, programSettings: true, parameters: false, telemetry: false, updates: false, drivingHome: false },
  })
  const noPages = deviceFeatures({ os, program: { name: 'tool', methods: ['acceptTerms', 'completeTraining', 'resetOnboarding'] }, software })
  expect(noPages.onboarding).toBe(false)
  const full = deviceFeatures({ os, program: { name: 'openpilot', methods: Object.keys(DEVICE_METHODS) }, software })
  expect(Object.entries(full).filter(([key]) => key !== 'show').every(([, value]) => value === true)).toBe(true)
  expect(Object.values(full.show).every((value) => value === true)).toBe(true)
})

test('getCapabilities lists the agent and program methods', () => {
  const capabilities = { os, program: { name: 'tool', methods: ['getMessage'] }, software }
  const bare = { os, program: null, software: null }
  expect(hasDeviceMethod(bare, 'getNetworkState')).toBe(true)
  expect(hasDeviceMethod(bare, 'installSoftware')).toBe(true)
  // Service registration is device-level: the agent signs it without a program.
  expect(hasDeviceMethod(bare, 'getServiceRegistration')).toBe(true)
  expect(hasDeviceMethod(bare, 'getOnboarding')).toBe(false)
  expect(hasDeviceMethod(bare, 'startStream')).toBe(false)
  expect(hasDeviceMethod(capabilities, 'getMessage')).toBe(true)
  // A newer agent method needs no app list.
  expect(hasDeviceMethod({ ...bare, os: { ...os, methods: ['futureMethod'] } }, 'futureMethod')).toBe(true)
  expect(hasDeviceMethod(undefined, 'getNetworkState')).toBe(false)
})
