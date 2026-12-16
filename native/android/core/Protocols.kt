package ai.asius.app.core

/** Protocol versions, one constant each. Registry: VamOS docs/agent.md. */
object Protocols {
    /** App session messages (field v). */
    const val SESSION = 7
    /** Bluetooth wire: plain hello, status characteristic, frames. */
    const val BLUETOOTH = 1
    /** Live-state status stream packets. */
    const val STATUS = 1
    /** Storage documents, key grants, and request proofs. */
    const val STORAGE = 2
    /** Every Asius device type starts with this prefix (asius-v0, asius-v1, ...). */
    const val DEVICE_TYPE_PREFIX = "asius-"
}

/** A JSON-RPC error from the device. JavaScript matches on code (VamOS docs/agent.md), never on message. */
class DeviceRpcException(val code: Int?, message: String, val data: Any?) : IllegalStateException(message) {
    companion object {
        fun from(value: Any?): DeviceRpcException {
            val error = value as? org.json.JSONObject
            val code = error?.opt("code") as? Int
            return DeviceRpcException(code, error?.optString("message")?.ifEmpty { null } ?: "Device method failed", error?.opt("data"))
        }
    }
}
