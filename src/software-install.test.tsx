import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChooseSoftware, installErrorMessage, validRepositoryUrl } from './software-install.tsx'

test('only remote Git repository URLs are accepted', () => {
  for (const url of ['https://example.com/owner/repo.git', 'https://example.com/owner/repo', 'git@example.com:owner/repo.git', 'ssh://git@example.com/owner/repo.git']) expect(validRepositoryUrl(url)).toBe(true)
  for (const url of ['', 'example.com/owner/repo', 'http://example.com/owner/repo', 'file:///data/repo', '/data/repo', 'https://example.com']) expect(validRepositoryUrl(url)).toBe(false)
})

test('install errors explain busy, missing launch.sh and clone failures', () => {
  expect(installErrorMessage(new Error('Device is busy: engaged'))).toContain('busy (engaged)')
  expect(installErrorMessage(new Error('The repository has no launch.sh'))).toContain('no launch.sh file in its root folder')
  expect(installErrorMessage(new Error("git clone failed: repository 'x' not found"))).toContain('could not download the repository')
  expect(installErrorMessage(new Error('Method not available: no program provides it'))).toContain('Update VamOS')
})

test('Choose software has no default repository and shows device install progress', () => {
  const html = renderToStaticMarkup(<ChooseSoftware connected install={async () => undefined} onInstalled={() => {}} />)
  expect(html).toContain('Choose software')
  expect(html).toMatch(/id="software-url"[^>]*value=""/)
  expect(html).toMatch(/id="software-branch"[^>]*value=""/)
  expect(html).not.toMatch(/placeholder="[^"]*(github|openpilot)/i)
  expect(html).toMatch(/type="submit"[^>]*disabled=""/)
  const installing = renderToStaticMarkup(<ChooseSoftware connected progress={{ state: 'installing', url: 'https://example.com/owner/repo.git' }} install={async () => undefined} onInstalled={() => {}} />)
  expect(installing).toContain('Installing https://example.com/owner/repo.git')
  expect(installing).toContain('Installing…')
  const failed = renderToStaticMarkup(<ChooseSoftware connected progress={{ state: 'failed', error: 'no launch.sh in repository root' }} install={async () => undefined} onInstalled={() => {}} />)
  expect(failed).toContain('no launch.sh file in its root folder')
  expect(renderToStaticMarkup(<ChooseSoftware connected={false} install={async () => undefined} onInstalled={() => {}} />)).toContain('Connect to the device to install software.')
})
