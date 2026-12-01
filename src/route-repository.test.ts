import { expect, test } from 'bun:test'
import { routeRepository } from './route-repository.ts'

test('repository links use the recorded fork, branch, and source revision', () => {
  const info = { gitRemote: 'https://github.com/asiusai/openpilot', gitBranch: 'feature/route-info', gitCommit: 'abc123456789', gitSrcCommit: 'def123456789' }
  expect(routeRepository(info)).toEqual({
    name: 'asiusai/openpilot',
    url: info.gitRemote,
    branch: `${info.gitRemote}/tree/feature%2Froute-info`,
    commit: `${info.gitRemote}/tree/def123456789`,
  })
  expect(routeRepository({ ...info, gitSrcCommit: undefined })?.commit).toBe(`${info.gitRemote}/tree/abc123456789`)
})

test('missing and unsafe repository values do not become links', () => {
  expect(routeRepository(undefined)).toBeUndefined()
  for (const gitRemote of ['javascript:alert(1)', 'file:///private/repo', 'https://user:secret@github.com/a/b', 'https://github.com/a/b?token=secret', 'not a URL']) expect(routeRepository({ gitRemote })).toBeUndefined()
  const repository = routeRepository({ gitRemote: 'https://github.com/asiusai/openpilot.git', gitCommit: '../invalid' })
  expect(repository?.url).toBe('https://github.com/asiusai/openpilot')
  expect(repository?.commit).toBeUndefined()
})
