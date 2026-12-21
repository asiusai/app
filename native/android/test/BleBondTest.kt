package ai.asius.app.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class BleBondTest {
    @Test fun android15SkipsRemoveBondAndMarksForeignBond() = runBlocking {
        var called = false
        val remains = BleBond.resetForeign(
            sdkInt = 35,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { called = true; throw NoSuchMethodError("removeBond") },
            waitUntilUnbonded = { false },
        )
        assertFalse(called)
        assertTrue(remains)
    }

    @Test fun android16RemovesForeignBondWhenSupported() = runBlocking {
        var called = false
        val remains = BleBond.resetForeign(
            sdkInt = 36,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { called = true; true },
            waitUntilUnbonded = { true },
        )
        assertTrue(called)
        assertFalse(remains)
    }

    @Test fun android16CatchesLinkageOrSecurityFailureWithoutCrashing() = runBlocking {
        val linkage = BleBond.resetForeign(
            sdkInt = 36,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { throw NoSuchMethodError("removeBond") },
            waitUntilUnbonded = { true },
        )
        val denied = BleBond.resetForeign(
            sdkInt = 36,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { throw SecurityException("denied") },
            waitUntilUnbonded = { true },
        )
        val refused = BleBond.resetForeign(
            sdkInt = 36,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { false },
            waitUntilUnbonded = { true },
        )
        val timedOut = BleBond.resetForeign(
            sdkInt = 36,
            isBonded = { true },
            savedAddresses = emptyList(),
            address = "AA:BB:CC:DD:EE:FF",
            removeBond = { true },
            waitUntilUnbonded = { false },
        )
        assertTrue(linkage)
        assertTrue(denied)
        assertTrue(refused)
        assertTrue(timedOut)
    }

    @Test fun ownedOrAbsentBondNeedsNoRemoval() = runBlocking {
        var called = false
        assertFalse(BleBond.resetForeign(36, { true }, listOf("aa:bb:cc:dd:ee:ff"), "AA:BB:CC:DD:EE:FF", { called = true; true }, { true }))
        assertFalse(BleBond.resetForeign(36, { false }, emptyList(), "AA:BB:CC:DD:EE:FF", { called = true; true }, { true }))
        assertFalse(called)
    }

    @Test fun staleBondRefinesGattAndTimeoutErrorsOnly() = runBlocking {
        val gatt = BleGattStatusException(137, "Bluetooth operation failed (137)")
        val refinedGatt = BleBond.refinePairingError(gatt, foreignBondRemains = true, stillBonded = true)
        assertEquals(BleBond.FORGET_MESSAGE, refinedGatt.message)
        assertSame(gatt, refinedGatt.cause)

        val timeout = runCatching { withTimeout(1) { delay(50) } }.exceptionOrNull() as Exception
        val refinedTimeout = BleBond.refinePairingError(timeout, foreignBondRemains = true, stillBonded = true)
        assertEquals(BleBond.FORGET_MESSAGE, refinedTimeout.message)

        // Device RPC errors and explicit status checks stay unchanged.
        val rpc = DeviceRpcException(-32011, "Device needs new pairing", null)
        assertSame(rpc, BleBond.refinePairingError(rpc, foreignBondRemains = true, stillBonded = true))
        val modeOff = IllegalStateException("Device pairing mode is off.")
        assertSame(modeOff, BleBond.refinePairingError(modeOff, foreignBondRemains = true, stillBonded = true))
        // Without a remaining foreign bond, GATT errors stay unchanged.
        assertSame(gatt, BleBond.refinePairingError(gatt, foreignBondRemains = false, stillBonded = true))
        assertSame(gatt, BleBond.refinePairingError(gatt, foreignBondRemains = true, stillBonded = false))
    }
}
