import { expect, it } from 'bun:test'
import { createModuleRecovery } from './module-recovery.ts'

it('recovers once per build across reloads without removing app identity or access', () => {
  const values = new Map([
    ['app-identity', 'retained'],
    ['paired-devices', 'retained'],
  ])
  let reloads = 0
  let online = false
  const dependencies = {
    online: () => online,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    },
    reload: () => {
      reloads++
    },
  }
  const recover = createModuleRecovery('build-a', dependencies)
  expect(recover()).toBe(false)
  online = true
  expect(recover()).toBe(true)
  expect(recover()).toBe(false)
  expect(createModuleRecovery('build-a', dependencies)()).toBe(false)
  expect(reloads).toBe(1)
  expect(createModuleRecovery('build-b', dependencies)()).toBe(true)
  expect(reloads).toBe(2)
  expect(values.get('app-identity')).toBe('retained')
  expect(values.get('paired-devices')).toBe('retained')
})

it('does not risk a reload loop when the browser blocks session storage', () => {
  let reloads = 0
  const recover = createModuleRecovery('build-a', {
    online: () => true,
    storage: {
      getItem: () => {
        throw new Error('Storage blocked')
      },
      setItem: () => {},
    },
    reload: () => {
      reloads++
    },
  })
  expect(recover()).toBe(false)
  expect(reloads).toBe(0)
})
