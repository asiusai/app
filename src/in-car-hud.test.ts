import { describe, expect, test } from 'bun:test'
import { headRotation, unwrapRotation } from './in-car-hud.ts'

describe('comma four head indicator', () => {
  test('the forward pose uses the unrotated cone, not a quarter turn', () => {
    expect(headRotation(0, 0, false)).toBe(0)
    expect(headRotation(0, 0, true)).toBe(0)
  })
  test('lateral poses use the driver monitoring LHD/RHD convention', () => {
    const level = -Math.PI / 30
    expect(headRotation(level, 0.3, false)).toBe(90)
    expect(headRotation(level, -0.3, false)).toBe(-90)
    expect(headRotation(level, 0.3, true)).toBe(-90)
    expect(headRotation(level, -0.3, true)).toBe(90)
    expect(headRotation(-0.3, 0, false)).toBe(-180)
  })
  test('crossing the angle boundary takes the short path', () => {
    expect(unwrapRotation(179, -179)).toBe(181)
    expect(unwrapRotation(-179, 179)).toBe(-181)
    expect(unwrapRotation(719, 1)).toBe(721)
  })
})
