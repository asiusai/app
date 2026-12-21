export type SoftwareError = { title: string; message: string; details: string; kind: 'software' | 'network' }

export function describeSoftwareError(value: unknown): SoftwareError | undefined {
  const details = value instanceof Error ? value.message : typeof value === 'string' ? value.trim() : ''
  if (!details || details === 'N/A') return undefined
  const error = (title: string, message: string, kind: SoftwareError['kind'] = 'software'): SoftwareError => ({ title, message, details, kind })
  const invalidBranch = details.match(/['"]([^'"\n]+)['"] is not a valid branch name/i)
  if (invalidBranch) return error('Invalid update branch', `The update branch is set to ${invalidBranch[1]}. Choose an available branch under Software, then check for updates again.`)
  if (/couldn't find remote ref|remote branch .+ not found/i.test(details)) return error('Update branch not found', 'The selected branch is no longer available. Choose an available branch under Software and check for updates again.')
  if (/no space left on device|disk full/i.test(details)) return error('Not enough storage', 'The device ran out of space while updating. Free some storage, then try again.')
  if (/would be overwritten|local changes.*overwrite/i.test(details)) return error('Local software changes block the update', 'Review the changes on the device before retrying the update.')
  if (
    /no internet connection|connect the device to the internet|could not resolve|temporary failure in name resolution|name or service not known|network is unreachable|network is down|no route to host|failed to connect|connection (?:refused|reset)|(?:connection|connect|read|request|operation) timed out|connecttimeout|readtimeout/i.test(
      details,
    )
  )
    return error('No internet connection', 'Connect the device to Wi-Fi to check for updates.', 'network')
  if (/updater is unavailable|updater is not running/i.test(details)) return error('Updater unavailable', 'The updater is not running yet. Wait a moment and try again.')
  if (/device is busy|disengage/i.test(details)) return error('Disengage to update', 'Disengage openpilot before changing or checking software updates.')
  if (/timed?\s*out|timeout/i.test(details)) return error('Update request timed out', 'The update request took too long. Check the device connection and update status before trying again.')
  if (/authentication failed|permission denied \(publickey\)|could not read username/i.test(details))
    return error('Cannot access the software repository', 'The device could not sign in to the software repository. Check its repository access before retrying.')
  const reason = details
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^(fatal|error):\s*\S/i.test(line))
    ?.replace(/^(fatal|error):\s*/i, '')
  if (reason) return error('Software update failed', reason.length > 220 ? `${reason.slice(0, 217)}...` : reason)
  if (/git[\s\S]*checkout/i.test(details)) return error('Could not prepare the update', 'The device could not switch to the selected software version. Check the update branch and open technical details for the full error.')
  if (!details.includes('\n') && details.length <= 160 && !/^command failed:/i.test(details)) return error('Software update failed', details)
  return error('Software update failed', 'The device could not complete this update request. Open technical details for the full error.')
}
