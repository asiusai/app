import { afterAll, expect, spyOn, test } from 'bun:test'
import { Capacitor } from '@capacitor/core'
import { demoAssetUrl } from './asset.ts'

const platform = spyOn(Capacitor, 'isNativePlatform')
afterAll(() => platform.mockRestore())

test('native demo requests use the hosted recording; web development uses the local one', () => {
  const path = '/demo/recordings/00000001--0d3e0d3e0d/files/0/rlog.zst'
  platform.mockReturnValue(true)
  expect(demoAssetUrl(path)).toBe(`https://app.asius.ai${path}`)
  platform.mockReturnValue(false)
  expect(demoAssetUrl(path)).toBe(path)
})
