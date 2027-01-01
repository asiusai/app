import { expect, test } from 'bun:test'
import { deviceFeatures, hasDeviceMethod } from './device-capabilities.ts'
import { AGENT_METHOD_SCHEMAS, DEVICE_METHODS, FULL_PERMISSIONS, READ_PERMISSIONS } from './device-methods.ts'

const os = { version: '18.17', methods: Object.keys(AGENT_METHOD_SCHEMAS) }

const stack = { url: 'https://example.com/owner/program.git', branch: 'main' }

test('device features stay off until stack registers their methods, while UI visibility keeps driving sections while unknown or starting', () => {
  expect(deviceFeatures(undefined)).toMatchObject({
    known: false,
    stackInstalled: null,
    live: false,
    navigation: false,
    programSettings: false,
    show: { live: true, navigation: true, programSettings: true, parameters: true, telemetry: true, updates: true, drivingHome: true },
  })
  const empty = deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack: null })
  expect(empty).toMatchObject({
    known: true,
    stackInstalled: false,
    stackRunning: false,
    drivingHome: false,
    updates: false,
    onboarding: false,
    show: { live: false, navigation: false, programSettings: false, parameters: false, telemetry: false, updates: false, drivingHome: false },
  })
  const stopped = deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack: { ...stack, name: null, methods: [] } })
  expect(stopped).toMatchObject({
    stackInstalled: true,
    stackRunning: false,
    live: false,
    show: { live: true, navigation: true, programSettings: true, parameters: true, telemetry: true, updates: true, drivingHome: true },
  })
  const partial = deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack: { ...stack, name: 'tool', methods: ['getParams', 'setParams'] } })
  expect(partial).toMatchObject({
    stackRunning: true,
    programSettings: true,
    parameters: true,
    live: false,
    navigation: false,
    drivingHome: false,
    show: { live: false, navigation: false, programSettings: true, parameters: true, telemetry: false, updates: false, drivingHome: false },
  })
  const noPages = deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack: { ...stack, name: 'tool', methods: ['setOnboarding'] } })
  expect(noPages.onboarding).toBe(false)
  const full = deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack: { ...stack, name: 'openpilot', methods: Object.keys(DEVICE_METHODS) } })
  expect(Object.entries(full).filter(([key]) => key !== 'show').every(([, value]) => value === true)).toBe(true)
  expect(Object.values(full.show).every((value) => value === true)).toBe(true)
  const readOnlyNoStorage = deviceFeatures({ permissions: { storage: false, read: true, write: false }, os, stack: { ...stack, name: 'openpilot', methods: Object.keys(DEVICE_METHODS) } })
  expect(readOnlyNoStorage.storage).toBe(false)
  expect(readOnlyNoStorage.write).toBe(false)
})

test('getCapabilities lists the agent and stack methods', () => {
  const capabilities = { permissions: FULL_PERMISSIONS, os, stack: { ...stack, name: 'tool', methods: ['getMessage'] } }
  const bare = { permissions: FULL_PERMISSIONS, os, stack: null }
  expect(hasDeviceMethod(bare, 'getNetworkState')).toBe(true)
  expect(hasDeviceMethod(bare, 'installStack')).toBe(true)
  // VamOS settings are device-level: vamosd owns them without an installed stack.
  expect(hasDeviceMethod(bare, 'setSettings')).toBe(true)
  expect(hasDeviceMethod(bare, 'getOnboarding')).toBe(false)
  expect(hasDeviceMethod(bare, 'startStream')).toBe(false)
  expect(hasDeviceMethod(capabilities, 'getMessage')).toBe(true)
  // A newer agent method needs no app list.
  expect(hasDeviceMethod({ ...bare, os: { ...os, methods: ['futureMethod'] } }, 'futureMethod')).toBe(true)
  expect(hasDeviceMethod(undefined, 'getNetworkState')).toBe(false)
})

test('a read peer has no write features', () => {
  const read = deviceFeatures({ permissions: READ_PERMISSIONS, os, stack: { ...stack, name: 'openpilot', methods: ['setNavigationDestination', 'getNavigationRoute'] } })
  expect(read.write).toBe(false)
  expect(read.navigation).toBe(true)
  expect(deviceFeatures({ permissions: FULL_PERMISSIONS, os, stack }).write).toBe(true)
})

test('missing permissions default to full permissions', () => {
  expect(AGENT_METHOD_SCHEMAS.getAuthorizedPeers.result.parse({ peers: [{ publicKey: 'a' }] }).peers[0].permissions).toEqual(FULL_PERMISSIONS)
  expect(AGENT_METHOD_SCHEMAS.getCapabilities.result.parse({ os, stack: null }).permissions).toEqual(FULL_PERMISSIONS)
})

test('expiry helpers compute timestamps and format labels cleanly', async () => {
  const { expiryTimestamp, formatExpiry } = await import('./access-roles.tsx')
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0)
  const nowSec = Math.floor(nowMs / 1000)
  expect(expiryTimestamp('never', nowMs)).toBeNull()
  expect(expiryTimestamp('1h', nowMs)).toBe(nowSec + 3600)
  expect(expiryTimestamp('30d', nowMs)).toBe(nowSec + 30 * 86400)
  expect(formatExpiry(null, nowMs)).toBeNull()
  expect(formatExpiry(nowSec - 5, nowMs)).toBe('Expired')
  expect(formatExpiry(nowSec + 1800, nowMs)).toBe('Expires in 30 min')
  expect(formatExpiry(nowSec + 5 * 3600, nowMs)).toBe('Expires in 5 h')
  expect(formatExpiry(nowSec + 30 * 86400, nowMs)).toMatch(/^Expires /)
})
