package ai.asius.app.core

import kotlinx.coroutines.CompletableDeferred
import java.util.UUID

internal class BleGattStatusException(val status: Int, message: String) : IllegalStateException(message)

/** Unsolicited MTU events must never finish an unrelated security read or write. */
internal class BleOperation(private val kind: Kind, private val id: UUID? = null) {
    enum class Kind { SERVICES, READ, WRITE, DESCRIPTOR, MTU }
    val result = CompletableDeferred<ByteArray>()

    fun complete(kind: Kind, id: UUID?, status: Int, bytes: ByteArray): Boolean {
        if (this.kind != kind || this.id != id) return false
        if (status == 0) result.complete(bytes)
        else result.completeExceptionally(BleGattStatusException(status, "Bluetooth operation failed ($status). Check the phone pairing prompt and device pairing mode."))
        return true
    }
}
