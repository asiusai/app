package ai.asius.app.core

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class BleOperationTest {
    private val rx = UUID.randomUUID()

    @Test fun unsolicitedMtuCannotCompleteSecurityRead() = runBlocking {
        val operation = BleOperation(BleOperation.Kind.READ, rx)
        assertFalse(operation.complete(BleOperation.Kind.MTU, null, 0, byteArrayOf()))
        assertFalse(operation.result.isCompleted)
        assertTrue(operation.complete(BleOperation.Kind.READ, rx, 0, byteArrayOf(1)))
        assertArrayEquals(byteArrayOf(1), operation.result.await())
    }

    @Test fun unrelatedCallbacksCannotCompleteWrite() = runBlocking {
        val operation = BleOperation(BleOperation.Kind.WRITE, rx)
        assertFalse(operation.complete(BleOperation.Kind.READ, rx, 0, byteArrayOf(1)))
        assertFalse(operation.complete(BleOperation.Kind.WRITE, UUID.randomUUID(), 0, byteArrayOf()))
        assertFalse(operation.complete(BleOperation.Kind.DESCRIPTOR, rx, 0, byteArrayOf()))
        assertFalse(operation.result.isCompleted)
        assertTrue(operation.complete(BleOperation.Kind.WRITE, rx, 0, byteArrayOf()))
        operation.result.await()
        Unit
    }

    @Test fun securityFailureRemainsAFailure() = runBlocking {
        val operation = BleOperation(BleOperation.Kind.READ, rx)
        assertTrue(operation.complete(BleOperation.Kind.READ, rx, 5, byteArrayOf()))
        try { operation.result.await(); fail("Authentication failure was ignored") }
        catch (error: IllegalStateException) { assertTrue(error.message!!.contains("(5)")) }
    }
}
