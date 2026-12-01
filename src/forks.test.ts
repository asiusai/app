import { describe, expect, it } from 'bun:test'
import { getFork } from './forks.ts'

describe('device fork', () => {
  it('uses the current software identity', () => {
    expect(getFork({ fork: 'openpilot' })).toBe('openpilot')
  })
  it('hides fork controls when identity is absent or unsupported', () => {
    expect(getFork(undefined)).toBe('unknown')
    expect(getFork({})).toBe('unknown')
    expect(getFork({ fork: 'sunnypilot' })).toBe('unknown')
    expect(getFork({ fork: 'new-fork' })).toBe('unknown')
  })
})
