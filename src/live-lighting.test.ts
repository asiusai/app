import { expect, test } from 'bun:test'
import { automaticLighting, LiveLighting } from './live-lighting.ts'

test('sliders coalesce updates and closing serializes automatic control after the last write', async () => {
  const calls: any[] = []
  let finish: (() => void) | undefined
  const control = new LiveLighting(
    {
      callMethod: async (_device, method, params) => {
        calls.push({ method, params })
        if (calls.length === 1)
          await new Promise<void>((resolve) => {
            finish = resolve
          })
        return { expiresIn: 5 }
      },
    },
    'device',
    () => {
      throw new Error('Unexpected error')
    },
  )
  control.set(automaticLighting)
  for (let irMa = 1; irMa <= 30; irMa++) control.set({ led: { color: '#123456', brightness: 6 }, irMa })
  await Bun.sleep(140)
  expect(calls).toHaveLength(1)
  expect(calls[0].params.irMa).toBe(30)
  control.close()
  expect(calls).toHaveLength(1)
  finish!()
  await Bun.sleep(10)
  expect(calls).toHaveLength(2)
  expect(calls[1].params).toEqual({ lease: calls[0].params.lease, led: null, irMa: null })
  control.set({ led: null, irMa: 15 })
  await Bun.sleep(120)
  expect(calls).toHaveLength(2)
})

test('an unchanged manual level renews the lease and a failed renewal stops retries', async () => {
  const calls: unknown[] = []
  const errors: string[] = []
  const control = new LiveLighting(
    {
      callMethod: async (_device, _method, params) => {
        calls.push(params)
        if (calls.length === 2) throw new Error('Ignition is on')
        return { expiresIn: 5 }
      },
    },
    'device',
    (error) => errors.push(error),
  )
  try {
    control.set({ led: null, irMa: 10 })
    await Bun.sleep(1150)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
    expect(errors).toEqual(['Ignition is on'])
    await Bun.sleep(1050)
    expect(calls).toHaveLength(2)
  } finally {
    control.close()
  }
})
