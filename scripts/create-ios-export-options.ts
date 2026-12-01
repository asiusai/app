import { writeFile } from 'node:fs/promises'
import { build } from 'plist'

const required = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const outputPath = required('IOS_EXPORT_OPTIONS_PATH')
const profileName = required('IOS_PROVISIONING_PROFILE_NAME')
const teamId = required('APPLE_TEAM_ID')

await writeFile(
  outputPath,
  build({
    destination: 'export',
    manageAppVersionAndBuildNumber: false,
    method: 'app-store-connect',
    provisioningProfiles: { 'ai.asius.app': profileName },
    signingCertificate: 'Apple Distribution',
    signingStyle: 'manual',
    stripSwiftSymbols: true,
    teamID: teamId,
    uploadSymbols: true,
  }),
)
