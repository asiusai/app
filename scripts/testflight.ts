import { appStoreApi, query, ref, required } from './app-store-api'

const api = appStoreApi()
const email = required('TESTER_EMAIL')
const app = (await api(query('apps', { 'filter[bundleId]': 'ai.asius.app' }))).data[0]
if (!app) throw new Error('Asius app not found')
console.log(`App Store Connect: https://appstoreconnect.apple.com/apps/${app.id}/testflight`)
const users = (await api(query('users', { 'filter[username]': email }))).data
if (!users.length) throw new Error('The tester must first accept an App Store Connect user invitation. No account roles were changed.')
const groups = (await api(`apps/${app.id}/betaGroups?limit=200`)).data
console.log(
  'Internal groups:',
  groups.filter((g: any) => g.attributes.isInternalGroup).map((g: any) => ({ name: g.attributes.name, automatic: g.attributes.hasAccessToAllBuilds })),
)
const builds = (await api(query('builds', { 'filter[app]': app.id, sort: '-uploadedDate', limit: '10', ...(process.env.BUILD_NUMBER ? { 'filter[version]': process.env.BUILD_NUMBER } : {}) }))).data
console.log(
  'Builds:',
  builds.map((b: any) => ({ version: b.attributes.version, state: b.attributes.processingState, expired: b.attributes.expired })),
)
if (process.env.DISTRIBUTE !== 'true') process.exit(0)
const build = builds.find((b: any) => b.attributes.processingState === 'VALID' && !b.attributes.expired)
if (!build) throw new Error('No processed build available. Retry after Apple finishes processing.')
let group = groups.find((g: any) => g.attributes.name === 'Asius Internal' && g.attributes.isInternalGroup)
if (!group) group = (await api('betaGroups', 'POST', { data: { type: 'betaGroups', attributes: { name: 'Asius Internal', isInternalGroup: true, hasAccessToAllBuilds: true }, relationships: { app: { data: ref('apps', app.id) } } } })).data
const testers = (await api(query('betaTesters', { 'filter[email]': email }))).data
console.log(
  'Matching testers:',
  testers.map((t: any) => ({ id: t.id, type: t.attributes.inviteType, state: t.attributes.state })),
)
let tester = testers[0]
if (!tester)
  tester = (
    await api('betaTesters', 'POST', {
      data: { type: 'betaTesters', attributes: { email, firstName: users[0].attributes.firstName, lastName: users[0].attributes.lastName }, relationships: { betaGroups: { data: [ref('betaGroups', group.id)] } } },
    })
  ).data
else {
  const members = (await api(`betaGroups/${group.id}/betaTesters?limit=200`)).data
  if (!members.some((t: any) => t.id === tester.id)) await api(`betaGroups/${group.id}/relationships/betaTesters`, 'POST', { data: [ref('betaTesters', tester.id)] })
  else console.log('Tester already belongs to the internal group.')
}
const groupBuilds = (await api(`betaGroups/${group.id}/builds?limit=200`)).data
if (!groupBuilds.some((b: any) => b.id === build.id)) {
  if (group.attributes.hasAccessToAllBuilds) throw new Error('Apple has not yet made this build available to the automatic internal group. Retry after processing.')
  throw new Error('Enable automatic distribution for Asius Internal in App Store Connect. Apple does not allow manual internal build assignment through this API.')
}
console.log(`Distributed build ${build.attributes.version} to Asius Internal.`)
const detail = await api(`builds/${build.id}/buildBetaDetail`)
console.log('Internal build state:', detail.data.attributes.internalBuildState)
