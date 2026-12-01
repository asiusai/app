const RECOVERY_KEY = 'asius-module-recovery'

type RecoveryDependencies = {
  online: () => boolean
  storage: Pick<Storage, 'getItem' | 'setItem'>
  reload: () => void
}

// The browser caches failed imports. Reload once per build, retaining app keys
// and device access, without looping when an asset remains unavailable.
export const createModuleRecovery = (build: string, dependencies: RecoveryDependencies) => {
  let reloading = false
  return () => {
    if (reloading || !dependencies.online()) return false
    try {
      if (dependencies.storage.getItem(RECOVERY_KEY) === build) return false
      dependencies.storage.setItem(RECOVERY_KEY, build)
    } catch {
      return false
    }
    reloading = true
    dependencies.reload()
    return true
  }
}
