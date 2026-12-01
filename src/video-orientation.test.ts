import { expect, test } from 'bun:test'
import { VideoOrientation } from './video-orientation.ts'

test('exit and re-entry wait for a pending native landscape request', async () => {
  const calls: string[] = []
  let finish: () => void = () => {}
  const control = new VideoOrientation({
    orientation: async () => ({ type: 'portrait-primary' }),
    lock: async ({ orientation }) => {
      calls.push(orientation)
      if (calls.length === 1)
        await new Promise<void>((resolve) => {
          finish = resolve
        })
    },
    unlock: async () => {
      calls.push('unlock')
    },
  })
  void control.set(true)
  await Promise.resolve()
  void control.set(false)
  const entered = control.set(true)
  expect(calls).toEqual(['landscape'])
  finish()
  await entered
  expect(calls).toEqual(['landscape', 'unlock', 'landscape'])
  await control.set(false)
  expect(calls.at(-1)).toBe('unlock')
})

test('an unsupported lock does not prevent cleanup or a later attempt', async () => {
  const calls: string[] = []
  const control = new VideoOrientation({
    orientation: async () => ({ type: 'portrait-primary' }),
    lock: async () => {
      calls.push('lock')
      throw new Error('Orientation lock unavailable')
    },
    unlock: async () => {
      calls.push('unlock')
    },
  })
  await control.set(true)
  await control.set(false)
  await control.set(true)
  expect(calls).toEqual(['lock', 'unlock', 'lock'])
})

test('native exit restores the starting orientation before releasing its lock', async () => {
  const calls: string[] = []
  const control = new VideoOrientation(
    {
      orientation: async () => ({ type: 'portrait-primary' }),
      lock: async ({ orientation }) => {
        calls.push(orientation)
      },
      unlock: async () => {
        calls.push('unlock')
      },
    },
    true,
    async (type) => {
      calls.push(`rotated:${type}`)
    },
  )
  await control.set(true)
  await control.set(false)
  expect(calls).toEqual(['landscape', 'portrait-primary', 'rotated:portrait-primary', 'unlock'])
})
