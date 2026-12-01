import { expect, test, mock } from 'bun:test'
import { saveSoundVolume } from './sound-volume-settings'

test('saves the selected gain before requesting one preview', async () => {
  const calls: string[] = []
  const onSaved = mock(() => {})
  const message = await saveSoundVolume(37, {
    isCurrent: () => true, preview: true, onSaved,
    callMethod: async (method, params) => {
      calls.push(method)
      if (method === 'saveParams') {
        expect(params).toEqual({ params_to_update: { SoundVolume: 37 } })
        return { SoundVolume: 'ok' }
      }
      expect(onSaved).toHaveBeenCalledWith(37)
      return { queued: true }
    },
  })
  expect(calls).toEqual(['saveParams', 'previewSound'])
  expect(message).toContain('preview requested')
})

test('a changed device or failed save never triggers a preview', async () => {
  let current = true
  const onSaved = mock(() => {})
  const callMethod = mock(async () => { current = false; return { SoundVolume: 'ok' } })
  expect(await saveSoundVolume(80, { callMethod, isCurrent: () => current, preview: true, onSaved })).toBe('')
  expect(callMethod).toHaveBeenCalledTimes(1)
  expect(onSaved).not.toHaveBeenCalled()
  const rejected = mock(async () => ({ SoundVolume: 'error: invalid' }))
  await expect(saveSoundVolume(80, { callMethod: rejected, isCurrent: () => true, preview: true, onSaved })).rejects.toThrow('invalid')
  expect(rejected).toHaveBeenCalledTimes(1)
})

test('saving onroad skips preview and preview rejection preserves the saved value', async () => {
  const onSaved = mock(() => {})
  const callMethod = mock(async (method: string) => {
    if (method === 'previewSound') throw new Error('Ignition changed')
    return { SoundVolume: 'ok' }
  })
  expect(await saveSoundVolume(50, { callMethod, isCurrent: () => true, preview: false, onSaved })).toContain('ignition off')
  expect(callMethod).toHaveBeenCalledTimes(1)
  expect(await saveSoundVolume(60, { callMethod, isCurrent: () => true, preview: true, onSaved })).toContain('Volume saved. Preview unavailable')
  expect(onSaved).toHaveBeenLastCalledWith(60)
})

test('invalid values never reach the device', async () => {
  const callMethod = mock(async () => ({}))
  for (const value of [0, 9, 101, 80.5, NaN, Infinity]) {
    await expect(saveSoundVolume(value, { callMethod, isCurrent: () => true, preview: true, onSaved: () => {} })).rejects.toThrow()
  }
  expect(callMethod).not.toHaveBeenCalled()
})
