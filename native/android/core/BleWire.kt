package ai.asius.app.core

import java.nio.ByteBuffer
import org.json.JSONObject

/** Compact transport only. The session authenticates the unchanged full envelope. */
object BleWire {
    private const val MAGIC = 0xa7
    private const val MAX = 256 * 1024
    private val types = listOf("hello", "welcome", "data")
    fun encode(text: String): ByteArray {
        val outer = JSONObject(text)
        if (outer.optString("type") == "hello" && outer.optInt("v") == Protocols.BLUETOOTH) return text.toByteArray(Charsets.UTF_8)
        require(outer.getString("type") == "peer")
        val value = JSONObject(outer.getString("payload"))
        val kind = types.indexOf(value.getString("type"))
        require(kind >= 0 && value.getInt("v") == Protocols.SESSION && value.getString("transport") == "bluetooth")
        require(value.getString("from") == outer.getString("from") && value.getString("to") == outer.getString("to"))
        val parts = mutableListOf(byteArrayOf(MAGIC.toByte(), (kind + 1).toByte()), SessionCrypto.unbase58(value.getString("from")), SessionCrypto.unbase58(value.getString("to")))
        fun add(field: String, size: Int? = null) {
            val bytes = SessionCrypto.unb64(value.getString(field))
            require(if (size == null) bytes.size >= 16 else bytes.size == size)
            parts.add(bytes)
        }
        if (kind == 2) {
            add("sid", 48)
            val counter = value.getLong("n")
            require(counter in 1 until (1L shl 20))
            parts.add(ByteBuffer.allocate(4).putInt(counter.toInt()).array())
            add("ciphertext")
        } else {
            add("nonce", 32); add("kem", if (kind == 0) 1216 else 1120); add("key", 1952)
            if (kind == 1) add("hello", 48)
            add("sig", 3309)
        }
        val size = parts.sumOf { it.size }; require(size <= MAX)
        return ByteBuffer.allocate(size).apply { parts.forEach { put(it) } }.array()
    }
    fun decode(packet: ByteArray): String {
        require(packet.isNotEmpty() && packet.size <= MAX)
        if ((packet[0].toInt() and 255) != MAGIC) {
            val text = packet.toString(Charsets.UTF_8); val value = JSONObject(text)
            require(value.optString("type") == "hello" && value.optInt("v") == Protocols.BLUETOOTH)
            return text
        }
        val input = ByteBuffer.wrap(packet); input.get()
        val kind = (input.get().toInt() and 255) - 1; require(kind in types.indices)
        fun take(size: Int): ByteArray { require(size <= input.remaining()); return ByteArray(size).also { input.get(it) } }
        val from = SessionCrypto.base58(take(32)); val to = SessionCrypto.base58(take(32))
        val value = JSONObject().put("v", Protocols.SESSION).put("type", types[kind]).put("from", from).put("to", to).put("transport", "bluetooth")
        fun read(field: String, size: Int) { value.put(field, SessionCrypto.b64(take(size))) }
        if (kind == 2) {
            read("sid", 48)
            val counter = input.int; require(counter in 1 until (1 shl 20) && input.remaining() >= 16)
            value.put("n", counter); read("ciphertext", input.remaining())
        } else {
            read("nonce", 32); read("kem", if (kind == 0) 1216 else 1120); read("key", 1952)
            if (kind == 1) read("hello", 48)
            read("sig", 3309)
        }
        require(!input.hasRemaining())
        return JSONObject().put("type", "peer").put("from", from).put("to", to).put("payload", value.toString()).toString()
    }
}
