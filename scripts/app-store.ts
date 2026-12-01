import { appendFile } from 'node:fs/promises'
import { appStoreApi, list, query, ref, required, type Api, type Resource } from './app-store-api'

const editable = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'])
const submitted = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'READY_FOR_DISTRIBUTION'])
const historical = new Set(['READY_FOR_DISTRIBUTION', 'REPLACED_WITH_NEW_VERSION'])
const state = (version: Resource) => version.attributes.appVersionState as string
const compare = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}
const validateVersion = (version: string) => {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Version must have three numeric components')
  return version
}

export function selectVersion(versions: Resource[], packageVersion: string, requested?: string): string {
  const active = versions.filter(v => !historical.has(state(v)))
  if (active.some(v => !editable.has(state(v)))) throw new Error('An iOS version is already in review or awaiting release. Finish that release first.')
  if (active.length > 1) throw new Error('More than one editable iOS version exists; resolve this in App Store Connect')
  if (requested) {
    validateVersion(requested)
    if (active.length && active[0].attributes.versionString !== requested) throw new Error('A different editable iOS version already exists')
    if (versions.some(v => compare(v.attributes.versionString, requested) >= 0 && v.attributes.versionString !== active[0]?.attributes.versionString)) throw new Error('The requested version must be newer than released versions')
    return requested
  }
  if (active.length) return validateVersion(active[0].attributes.versionString)
  const latest = versions.map(v => v.attributes.versionString as string).sort(compare).at(-1)
  if (!latest || compare(packageVersion, latest) > 0) return validateVersion(packageVersion)
  const [major, minor = '0', patch = '0'] = latest.split('.')
  return validateVersion(`${major}.${minor}.${Number(patch) + 1}`)
}

export class AppStoreRelease {
  constructor(private api: Api, private pause = (ms: number) => Bun.sleep(ms), private now = Date.now) {}

  async app() {
    const apps = await list(this.api, query('apps', { 'filter[bundleId]': 'ai.asius.app' }))
    if (apps.length !== 1) throw new Error('Expected exactly one ai.asius.app record')
    return apps[0]
  }

  versions(appId: string) {
    return list(this.api, query(`apps/${appId}/appStoreVersions`, { 'filter[platform]': 'IOS', limit: '200' }))
  }

  async waitForBuild(appId: string, version: string, number: string, timeoutMs = 25 * 60_000) {
    const deadline = this.now() + timeoutMs
    while (true) {
      const builds = await list(this.api, query('builds', {
        'filter[app]': appId, 'filter[version]': number,
        'filter[preReleaseVersion.version]': version, 'filter[preReleaseVersion.platform]': 'IOS',
      }))
      if (builds.length > 1) throw new Error('Ambiguous release build')
      const build = builds[0]
      if (build?.attributes.expired || ['FAILED', 'INVALID'].includes(build?.attributes.processingState)) throw new Error(`Build ${number} cannot be released: ${build.attributes.processingState}`)
      if (build?.attributes.processingState === 'VALID') {
        if (build.attributes.buildAudienceType !== 'APP_STORE_ELIGIBLE') throw new Error('Build is not eligible for public App Store distribution')
        return build
      }
      if (this.now() >= deadline) throw new Error(`Apple is still processing ${version} (${number}). Resume with app-store.yml; do not upload another build.`)
      console.error(`Waiting for Apple processing: ${version} (${number}), ${build?.attributes.processingState ?? 'not listed yet'}`)
      await this.pause(15_000)
    }
  }

  async submit(versionName: string, buildNumber: string, notes: string) {
    validateVersion(versionName)
    if (!/^\d+$/.test(buildNumber)) throw new Error('Build number must be numeric')
    if (!notes.trim() || notes.length > 4000) throw new Error('Release notes must contain 1–4000 characters')
    const app = await this.app()
    const versions = await this.versions(app.id)
    let version = versions.find(v => v.attributes.versionString === versionName)
    const build = await this.waitForBuild(app.id, versionName, buildNumber)
    const readBuild = async (id: string) => (await this.api(`appStoreVersions/${id}/build`)).data as Resource | null
    if (version && submitted.has(state(version))) {
      if ((await readBuild(version.id))?.id !== build.id) throw new Error('This version already has a different build in review or released')
      if (state(version) !== 'READY_FOR_DISTRIBUTION' && version.attributes.releaseType !== 'AFTER_APPROVAL') throw new Error('The existing submission does not use automatic release')
      return { app: app.id, version: versionName, build: buildNumber, state: state(version) }
    }
    // Never cancel an existing review or replace a submitted build.
    const ready = version && state(version) === 'READY_FOR_REVIEW'
    if (!ready) selectVersion(versions, versionName, versionName)
    const reviews = await list(this.api, query('reviewSubmissions', { 'filter[app]': app.id, 'filter[platform]': 'IOS', limit: '200' }))
    const pending = reviews.filter(r => r.attributes.state !== 'COMPLETE')
    if (pending.some(r => r.attributes.state !== 'READY_FOR_REVIEW') || pending.length > 1) throw new Error('Another submission needs attention in App Store Connect')
    let review = pending[0]
    const reviewItems = (id: string) => list(this.api, query(`reviewSubmissions/${id}/items`, { include: 'appStoreVersion', limit: '200' }))
    let items = review ? await reviewItems(review.id) : []
    if (items.some(i => i.relationships?.appStoreVersion?.data?.id !== version?.id)) throw new Error('The draft review contains other items; it will not be changed')
    if (!version) {
      version = (await this.api('appStoreVersions', 'POST', { data: {
        type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: versionName, releaseType: 'AFTER_APPROVAL', reviewType: 'APP_STORE' },
        relationships: { app: { data: ref('apps', app.id) } },
      } })).data as Resource
    }
    const attached = await readBuild(version.id)
    if (attached && attached.id !== build.id) throw new Error('The editable version already has a different build. Review it before replacing it.')
    if (ready) {
      if (attached?.id !== build.id || version.attributes.releaseType !== 'AFTER_APPROVAL') throw new Error('The ready review does not match this automatic release')
    } else {
      await this.api(`appStoreVersions/${version.id}`, 'PATCH', { data: {
        ...ref('appStoreVersions', version.id), attributes: { releaseType: 'AFTER_APPROVAL', earliestReleaseDate: null, reviewType: 'APP_STORE' },
        relationships: { build: { data: ref('builds', build.id) } },
      } })
      // Apple carries the published listing and screenshots into each new version.
      // Price, availability (including excluded regions), privacy and ratings are app-level settings.
      const localizations = await list(this.api, `appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=200`)
      if (!localizations.length) throw new Error('No inherited App Store listing. Complete the listing before resuming submission.')
      for (const localization of localizations) {
        const locale = localization.attributes.locale as string
        // Avoid replacing existing translations with English notes.
        if (!locale.startsWith('en-')) throw new Error(`Supply release notes for ${locale} in App Store Connect before adding automated localization support`)
        await this.api(`appStoreVersionLocalizations/${localization.id}`, 'PATCH', { data: {
          ...ref('appStoreVersionLocalizations', localization.id), attributes: { whatsNew: notes.trim() },
        } })
      }
    }
    if (!review) review = (await this.api('reviewSubmissions', 'POST', { data: {
      type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: ref('apps', app.id) } },
    } })).data
    if (!items.length) await this.api('reviewSubmissionItems', 'POST', { data: {
      type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: ref('reviewSubmissions', review.id) }, appStoreVersion: { data: ref('appStoreVersions', version.id) } },
    } })
    // Inspect the exact item set immediately before the irreversible submission.
    items = await reviewItems(review.id)
    if (items.length !== 1 || items[0].relationships?.appStoreVersion?.data?.id !== version.id) throw new Error('Unexpected review contents; submission stopped')
    await this.api(`reviewSubmissions/${review.id}`, 'PATCH', { data: { ...ref('reviewSubmissions', review.id), attributes: { submitted: true } } })
    const result = (await this.api(`reviewSubmissions/${review.id}`)).data as Resource
    if (!['WAITING_FOR_REVIEW', 'IN_REVIEW', 'COMPLETING', 'COMPLETE'].includes(result.attributes.state)) throw new Error(`Submission not confirmed: ${result.attributes.state}. Inspect it before retrying.`)
    return { app: app.id, version: versionName, build: buildNumber, state: result.attributes.state, submission: review.id }
  }
}

if (import.meta.main) {
  const api = appStoreApi()
  const release = new AppStoreRelease(api)
  const mode = process.argv[2]
  if (mode === 'resolve') {
    const app = await release.app()
    const packageVersion = (await Bun.file(new URL('../package.json', import.meta.url)).json()).version
    console.log(selectVersion(await release.versions(app.id), packageVersion, process.env.VERSION_NAME?.trim()))
  } else if (mode === 'status') {
    const app = await release.app()
    const versions = await release.versions(app.id)
    const reviews = await list(api, query('reviewSubmissions', { 'filter[app]': app.id, 'filter[platform]': 'IOS', limit: '200' }))
    console.log(JSON.stringify({
      app: app.id,
      versions: await Promise.all(versions.map(async v => ({
        version: v.attributes.versionString, state: state(v), releaseType: v.attributes.releaseType,
        build: (await api(`appStoreVersions/${v.id}/build`)).data?.attributes.version ?? null,
      }))),
      reviews: reviews.map(r => ({ id: r.id, state: r.attributes.state })),
    }, null, 2))
  } else if (mode === 'submit') {
    const notes = process.env.RELEASE_NOTES?.trim() || await Bun.file(new URL('../store/app-store/release-notes.txt', import.meta.url)).text()
    const result = await release.submit(required('VERSION_NAME'), required('BUILD_NUMBER'), notes)
    const url = result.submission ? `https://appstoreconnect.apple.com/apps/${result.app}/distribution/reviewsubmissions/details/${result.submission}` : `https://appstoreconnect.apple.com/apps/${result.app}/distribution`
    const summary = `Asius ${result.version} (${result.build}): **${result.state}**.\n\n[App Store Connect](${url}). Public release follows Apple approval.\n`
    console.log(summary)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
  } else throw new Error('Use resolve, status, or submit')
}
