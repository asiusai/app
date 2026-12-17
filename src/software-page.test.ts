import { expect, test } from 'bun:test'
import { osUpdateText } from './software-page.tsx'

test('VamOS update states read as plain text, and a committed update shows nothing', () => {
  expect(osUpdateText({ state: 'writing', version: '18.19' })).toBe('Installing VamOS 18.19…')
  expect(osUpdateText({ state: 'verified', version: '18.19' })).toBe('VamOS 18.19 is installed but not active yet.')
  expect(osUpdateText({ state: 'ready', version: '18.19' })).toBe('VamOS 18.19 starts at the next restart.')
  expect(osUpdateText({ state: 'failed', version: null })).toBe('VamOS update failed to install.')
  expect(osUpdateText({ state: 'committed', version: '18.18' })).toBeUndefined()
})
