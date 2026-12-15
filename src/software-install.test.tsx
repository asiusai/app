import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChooseSoftware, branchErrorMessage, installErrorMessage, validRepository } from './software-install.tsx'

const branches = async () => ({ url: 'https://github.com/asiusai/openpilot', default: 'master', branches: ['master', 'release'] })
const render = (props: Partial<Parameters<typeof ChooseSoftware>[0]> = {}) => renderToStaticMarkup(<ChooseSoftware connected install={async () => undefined} branches={branches} onInstalled={() => {}} {...props} />)

test('repositories are GitHub owner/repository or https Git URLs, like the agent accepts', () => {
  for (const url of ['asiusai/openpilot', 'owner/repo.name', 'https://example.com/owner/repo.git', 'https://git.example.com:8443/group/sub/repo']) expect(validRepository(url)).toBe(true)
  for (const url of ['', 'openpilot', 'example.com/owner/repo', 'http://example.com/owner/repo', 'git@example.com:owner/repo.git', 'file:///data/repo', 'https://example.com', 'https://example.com/../x'])
    expect(validRepository(url)).toBe(false)
})

test('install and branch errors explain busy, missing launch.sh, old VamOS and unreadable repositories', () => {
  expect(installErrorMessage(new Error('Device is busy: engaged'))).toContain('busy (engaged)')
  expect(installErrorMessage(new Error('The repository has no launch.sh'))).toContain('no launch.sh file in its root folder')
  expect(installErrorMessage(new Error("git clone failed: repository 'x' not found"))).toContain('could not download the repository')
  expect(installErrorMessage(new Error('Method not available: no program provides it'))).toContain('Update VamOS')
  expect(branchErrorMessage(new Error('Cannot read the repository: fatal: repository not found'))).toContain('cannot read this repository')
  expect(branchErrorMessage(new Error('Use an https:// Git repository URL or owner/repository'))).toBe('Enter owner/repository or an https:// Git URL.')
  expect(branchErrorMessage(new Error('Method not available: no program provides it'))).toContain('Update VamOS')
})

test('Choose software selects asiusai/openpilot first and waits for its branches before Install', () => {
  const html = render()
  expect(html).toContain('Choose software')
  expect(html).toMatch(/<input[^>]*name="software-source"[^>]*checked=""/)
  expect(html).toContain('asiusai/openpilot')
  expect(html).toContain('Other Git repository')
  expect(html).not.toContain('id="software-url"')
  expect(html).toContain('Reading branches…')
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Install openpilot/)
  expect(render({ connected: false })).toContain('Connect to the device to read branches')
})

test('Choose software shows device progress and a reported failure with retry', () => {
  const installing = render({ progress: { state: 'installing', url: 'https://example.com/owner/repo.git', branch: 'main' } })
  expect(installing).toContain('Installing…')
  expect(installing).toContain('owner/repo')
  expect(installing).toContain('main')
  expect(installing).not.toContain('name="software-source"')
  const failed = render({ progress: { state: 'failed', url: 'https://example.com/owner/repo.git', error: 'no launch.sh in repository root' } })
  expect(failed).toContain('Installation failed')
  expect(failed).toContain('no launch.sh file in its root folder')
  expect(failed).toContain('Try again')
  expect(failed).toContain('Change software')
})
