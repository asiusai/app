import type { RouteSummary } from './storage/schema.ts'

export function routeRepository(info: RouteSummary['info']) {
  if (!info?.gitRemote) return
  try {
    const url = new URL(info.gitRemote)
    const path = url.pathname.replace(/^\/|\/$/g, '').replace(/\.git$/, '')
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(path)) return
    const repository = `${url.origin}/${path}`
    const github = url.hostname === 'github.com'
    const commit = info.gitSrcCommit || info.gitCommit
    return {
      name: github ? path : `${url.host}/${path}`,
      url: repository,
      branch: github && info.gitBranch ? `${repository}/tree/${encodeURIComponent(info.gitBranch)}` : undefined,
      commit: github && commit && /^[a-f\d]{7,40}$/i.test(commit) ? `${repository}/tree/${commit}` : undefined,
    }
  } catch {
    return
  }
}
