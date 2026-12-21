import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describeSoftwareError } from './software-errors.ts'
import { SoftwareErrorNotice } from './software-error.tsx'

const checkout = "command failed: ['git', 'checkout', '--force', '--no-recurse-submodules', '-B', 'HEAD', 'FETCH_HEAD']\nfatal: 'HEAD' is not a valid branch name\nhint: See 'git help check-ref-format'"
test('explains the real HEAD checkout failure and keeps the complete diagnostic', () => {
  const error = describeSoftwareError(checkout)!
  expect(error.title).toBe('Invalid update branch')
  expect(error.message).toContain('Choose an available branch')
  expect(error.message).not.toContain('checkout')
  expect(error.details).toBe(checkout)
  const html = renderToStaticMarkup(createElement(SoftwareErrorNotice, { error }))
  expect(html).toContain('<details')
  expect(html).not.toContain('<details open')
  expect(html).toContain('Technical details')
})
test('does not invent a cause from the checkout command alone', () => {
  const error = describeSoftwareError("command failed: ['git', 'checkout', '--force']")!
  expect(error.title).toBe('Could not prepare the update')
  expect(error.message).not.toContain('Invalid')
  expect(describeSoftwareError('command failed: git\nfatal: No space left on device')?.title).toBe('Not enough storage')
  expect(describeSoftwareError('fatal: unexpected repository state')?.message).toBe('unexpected repository state')
  expect(describeSoftwareError('')).toBeUndefined()
})

test('distinguishes update connectivity failures from software faults', () => {
  for (const details of [
    'No internet connection. Connect the device to the internet and retry.',
    'fatal: Could not resolve host: github.com',
    'Network is unreachable',
    'Failed to connect to github.com',
    'Connection timed out',
    'ReadTimeout: update server',
  ]) {
    const error = describeSoftwareError(details)!
    expect(error.kind).toBe('network')
    expect(error.title).toBe('No internet connection')
    expect(error.details).toBe(details)
    const html = renderToStaticMarkup(createElement(SoftwareErrorNotice, { error }))
    expect(html).not.toContain('Technical details')
  }
  for (const details of ['No space left on device', 'Signature verification failed', 'Build timeout', checkout]) {
    expect(describeSoftwareError(details)?.kind).toBe('software')
  }
  const simple = describeSoftwareError('Updater is not running yet. Wait a moment and try again.')!
  expect(simple.title).toBe('Updater unavailable')
  expect(simple.message).not.toContain('Open technical details')
})
