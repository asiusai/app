import { expect, test } from 'bun:test'
import { AppStoreRelease, selectVersion } from './app-store'
import { list, type Api, type Resource } from './app-store-api'

const version = (number: string, state = 'READY_FOR_DISTRIBUTION'): Resource => ({
  type: 'appStoreVersions', id: `version-${number}`, attributes: { versionString: number, appVersionState: state, releaseType: 'AFTER_APPROVAL' },
})

test('public version selection advances the released version and reuses an editable version', () => {
  expect(selectVersion([version('1.0.0')], '1.0.0')).toBe('1.0.1')
  expect(selectVersion([version('1.9.9'), version('1.10.2')], '1.0.0')).toBe('1.10.3')
  expect(selectVersion([version('1.0.0')], '2.0.0')).toBe('2.0.0')
  expect(selectVersion([version('1.0.0'), version('1.0.1', 'PREPARE_FOR_SUBMISSION')], '1.0.0')).toBe('1.0.1')
  expect(() => selectVersion([version('1.0.0')], '1.0.0', '1.0.0')).toThrow('newer')
  expect(() => selectVersion([version('1.0.1', 'WAITING_FOR_REVIEW')], '1.0.0')).toThrow('already in review')
  expect(() => selectVersion([version('1.0.1', 'PREPARE_FOR_SUBMISSION')], '1.0.0', '1.0.2')).toThrow('different editable')
})

function apple() {
  const versions = [version('1.0.0')]
  const build: Resource = { type: 'builds', id: 'build-200161', attributes: { version: '200161', processingState: 'VALID', expired: false, buildAudienceType: 'APP_STORE_ELIGIBLE' } }
  const writes: { path: string; method: string; body: any }[] = []
  let attached: Resource | null = null
  let review: Resource | undefined
  let items: Resource[] = []
  let processing = 0
  let submissionError = false
  let polls = 0
  const api: Api = async (path, method = 'GET', body: any) => {
    const url = new URL(path, 'https://api.appstoreconnect.apple.com/v1/')
    path = url.pathname.replace('/v1/', '')
    if (method !== 'GET') writes.push({ path, method, body })
    if (path === 'apps') return { data: [{ type: 'apps', id: '6804665261', attributes: {} }] }
    if (path === 'apps/6804665261/appStoreVersions') return { data: versions }
    if (path === 'builds') {
      expect(url.searchParams.get('filter[version]')).toBe('200161')
      expect(url.searchParams.get('filter[preReleaseVersion.version]')).toBe('1.0.1')
      expect(url.searchParams.get('filter[preReleaseVersion.platform]')).toBe('IOS')
      polls++
      return { data: processing-- > 0 ? [] : [build] }
    }
    if (path.endsWith('/build')) return { data: attached }
    if (path === 'appStoreVersions' && method === 'POST') {
      const created = version(body.data.attributes.versionString, 'PREPARE_FOR_SUBMISSION')
      versions.push(created)
      return { data: created }
    }
    if (path === 'appStoreVersions/version-1.0.1' && method === 'PATCH') {
      expect(body.data.relationships.build.data.id).toBe(build.id)
      attached = build
      Object.assign(versions.at(-1)!.attributes, body.data.attributes)
      return { data: versions.at(-1) }
    }
    if (path.endsWith('/appStoreVersionLocalizations')) return { data: [{ id: 'en-us', type: 'appStoreVersionLocalizations', attributes: { locale: 'en-US' } }] }
    if (path === 'appStoreVersionLocalizations/en-us' && method === 'PATCH') return { data: body.data }
    if (path === 'reviewSubmissions') {
      if (method === 'POST') review = { type: 'reviewSubmissions', id: 'review', attributes: { state: 'READY_FOR_REVIEW' } }
      return { data: method === 'GET' ? (review ? [review] : []) : review }
    }
    if (path === 'reviewSubmissionItems' && method === 'POST') {
      items.push({ ...body.data, id: 'item', attributes: {} })
      versions.at(-1)!.attributes.appVersionState = 'READY_FOR_REVIEW'
      return { data: items.at(-1) }
    }
    if (path === 'reviewSubmissions/review/items') {
      expect(url.searchParams.get('include')).toBe('appStoreVersion')
      return { data: items }
    }
    if (path === 'reviewSubmissions/review') {
      if (method === 'PATCH') {
        if (submissionError) throw new Error('Apple validation failed')
        expect(body.data.attributes.submitted).toBe(true)
        review!.attributes.state = 'WAITING_FOR_REVIEW'
        versions.at(-1)!.attributes.appVersionState = 'WAITING_FOR_REVIEW'
      }
      return { data: review }
    }
    throw new Error(`Unexpected API call: ${method} ${path}`)
  }
  return {
    api, versions, build, writes,
    delay: (attempts: number) => { processing = attempts },
    failSubmission: (fail: boolean) => { submissionError = fail },
    conflictingReview: () => {
      review = { type: 'reviewSubmissions', id: 'review', attributes: { state: 'READY_FOR_REVIEW' } }
      items = [{ type: 'reviewSubmissionItems', id: 'other', attributes: {}, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'other-version' } } } }]
    },
    get polls() { return polls },
  }
}

test('waits for the exact build, submits it once and preserves app-level availability', async () => {
  const remote = apple()
  remote.delay(2)
  const release = new AppStoreRelease(remote.api, async () => {})
  const result = await release.submit('1.0.1', '200161', 'Improved recording playback.')
  expect(result.state).toBe('WAITING_FOR_REVIEW')
  expect(remote.polls).toBe(3)
  expect(remote.writes.find(w => w.path === 'appStoreVersions')?.body.data.attributes.releaseType).toBe('AFTER_APPROVAL')
  expect(remote.writes.find(w => w.path === 'appStoreVersionLocalizations/en-us')?.body.data.attributes.whatsNew).toBe('Improved recording playback.')
  expect(remote.writes.some(w => /availability|price|territor|beta/i.test(w.path))).toBe(false)
  const count = remote.writes.length
  expect((await release.submit('1.0.1', '200161', 'Ignored on retry')).state).toBe('WAITING_FOR_REVIEW')
  expect(remote.writes).toHaveLength(count)
  remote.versions.at(-1)!.attributes.appVersionState = 'READY_FOR_DISTRIBUTION'
  expect((await release.submit('1.0.1', '200161', 'Ignored after release')).state).toBe('READY_FOR_DISTRIBUTION')
  expect(remote.writes).toHaveLength(count)
})

test('resumes an interrupted draft without duplicating the review or its item', async () => {
  const remote = apple()
  const release = new AppStoreRelease(remote.api)
  remote.failSubmission(true)
  await expect(release.submit('1.0.1', '200161', 'Fixes')).rejects.toThrow('Apple validation failed')
  remote.failSubmission(false)
  expect((await release.submit('1.0.1', '200161', 'Fixes')).state).toBe('WAITING_FOR_REVIEW')
  expect(remote.writes.filter(w => w.path === 'reviewSubmissions' && w.method === 'POST')).toHaveLength(1)
  expect(remote.writes.filter(w => w.path === 'reviewSubmissionItems')).toHaveLength(1)
})

test('never submits unrelated draft items', async () => {
  const remote = apple()
  remote.conflictingReview()
  await expect(new AppStoreRelease(remote.api).submit('1.0.1', '200161', 'Fixes')).rejects.toThrow('other items')
  expect(remote.writes).toHaveLength(0)
})

test('processing failures, expiry and internal-only builds stop before store writes', async () => {
  for (const attributes of [{ processingState: 'FAILED' }, { expired: true }, { buildAudienceType: 'INTERNAL_ONLY' }]) {
    const remote = apple()
    Object.assign(remote.build.attributes, attributes)
    await expect(new AppStoreRelease(remote.api).submit('1.0.1', '200161', 'Fixes')).rejects.toThrow()
    expect(remote.writes).toHaveLength(0)
  }
})

test('processing timeout tells CI to resume the same build without re-uploading', async () => {
  const remote = apple()
  remote.delay(1000)
  let now = 0
  const release = new AppStoreRelease(remote.api, async ms => { now += ms }, () => now)
  await expect(release.waitForBuild('6804665261', '1.0.1', '200161', 30_000)).rejects.toThrow('Resume with app-store.yml')
  expect(remote.polls).toBe(3)
  expect(remote.writes).toHaveLength(0)
})

test('existing review cannot be redirected to a different build', async () => {
  const remote = apple()
  const release = new AppStoreRelease(remote.api)
  await release.submit('1.0.1', '200161', 'Fixes')
  const count = remote.writes.length
  // Return a distinct resource for the same requested number to simulate mismatched state.
  const original = remote.api
  const api: Api = async (path, method, body) => path.startsWith('builds?') ? { data: [{ ...remote.build, id: 'other-build' }] } : original(path, method, body)
  await expect(new AppStoreRelease(api).submit('1.0.1', '200161', 'Fixes')).rejects.toThrow('different build')
  expect(remote.writes).toHaveLength(count)
})

test('follows version pagination instead of assuming the first page is complete', async () => {
  const api: Api = async path => path === 'first' ? { data: [version('1.0.0')], links: { next: 'second' } } : { data: [version('2.0.0')] }
  expect(selectVersion(await list(api, 'first'), '1.0.0')).toBe('2.0.1')
})
