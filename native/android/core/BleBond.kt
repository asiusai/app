package ai.asius.app.core

import kotlinx.coroutines.TimeoutCancellationException

/**
 * Handles a Bluetooth bond that this app install did not create.
 * CompanionDeviceManager.removeBond(int) was added in Android 16 (API 36).
 */
internal object BleBond {
    const val REMOVE_BOND_API = 36
    const val FORGET_MESSAGE = "This phone already has an old Bluetooth pairing for this device. Forget this device in your phone's Bluetooth settings and try again."

    fun isForeign(bonded: Boolean, savedAddresses: Iterable<String>, address: String): Boolean =
        bonded && savedAddresses.none { it.equals(address, ignoreCase = true) }

    /**
     * Removes a foreign bond when supported (Android 16+). Returns true when a foreign bond still
     * remains and could not be removed automatically.
     */
    suspend fun resetForeign(
        sdkInt: Int,
        isBonded: () -> Boolean,
        savedAddresses: Iterable<String>,
        address: String,
        removeBond: () -> Boolean,
        waitUntilUnbonded: suspend () -> Boolean,
    ): Boolean {
        if (!isForeign(isBonded(), savedAddresses, address)) return false
        if (sdkInt < REMOVE_BOND_API) return true
        val removed = try { removeBond() } catch (_: LinkageError) { false } catch (_: SecurityException) { false }
        if (!removed) return true
        return !waitUntilUnbonded()
    }

    /** Replaces opaque GATT or timeout failures during pairing when an unremoved foreign bond remains. */
    fun refinePairingError(error: Exception, foreignBondRemains: Boolean, stillBonded: Boolean): Exception =
        if (foreignBondRemains && stillBonded && (error is BleGattStatusException || error is TimeoutCancellationException)) {
            IllegalStateException(FORGET_MESSAGE, error)
        } else {
            error
        }
}
