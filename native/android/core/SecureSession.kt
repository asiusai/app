package ai.asius.app.core

import java.security.*
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/** One authenticated AES-GCM envelope. Callers enforce audience and replay state. */
internal object EncryptedMessage {
    fun header(message: JSONObject): JSONObject = JSONObject().apply {
        for (field in listOf("v", "type", "from", "to", "transport", "sid", "n")) put(field, message.get(field))
    }
    private fun cipher(mode: Int, key: ByteArray, header: JSONObject, data: ByteArray): ByteArray {
        val value = header.get("n")
        require(value is Number && value.toDouble() == value.toLong().toDouble()) { "Invalid message counter" }
        val n = value.toLong()
        require(n in 1 until (1L shl 20) && header.getInt("v") == Protocols.SESSION && header.getString("type") == "data") { "Invalid encrypted message" }
        val nonce = java.nio.ByteBuffer.allocate(12).putLong(0).putInt(n.toInt()).array()
        return Cipher.getInstance("AES/GCM/NoPadding").run {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            updateAAD(SessionCrypto.canonical(header).toByteArray(Charsets.UTF_8)); doFinal(data)
        }
    }
    fun encrypt(key: ByteArray, header: JSONObject, text: String): JSONObject =
        JSONObject(header.toString()).put("ciphertext", SessionCrypto.b64(cipher(Cipher.ENCRYPT_MODE, key, header, text.toByteArray(Charsets.UTF_8))))
    fun decrypt(key: ByteArray, message: JSONObject): String {
        val plain = cipher(Cipher.DECRYPT_MODE, key, header(message), SessionCrypto.unb64(message.getString("ciphertext")))
        return Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(plain)).toString()
    }
}

/** Wire v7: signed ephemeral X-Wing, directional AES-GCM and RAM-only replay state. */
class SecureSession(private val identity: SessionCrypto, private val transport: String, private val now: () -> Long = { System.nanoTime() / 1000000 }) {
    data class Result(val peer: String, val reply: JSONObject? = null, val text: String? = null, val ready: Boolean = false)
    private data class Pending(val hello: JSONObject, val key: PqCrypto.KemKey, val created: Long)
    private data class Channel(val sid: String, val peer: String, val send: ByteArray, val receive: ByteArray, var tx: Long = 0, var rx: Long = 0, var created: Long, val started: Long = created, var bytesUsed: Long = 0, var status: StatusStream? = null)
    private val pending = mutableMapOf<String, Pending>()
    private val active = mutableMapOf<String, Channel>()
    private val candidates = mutableMapOf<String, Channel>()
    @Synchronized fun clear() { pending.clear(); active.clear(); candidates.clear() }
    @Synchronized fun forget(peer: String) { active.remove(peer); pending.remove(peer); candidates.entries.removeAll { it.value.peer == peer } }
    @Synchronized fun ready(peer: String) = active[peer]?.let { usable(it) } == true
    private fun usable(channel: Channel, extra: Int = 0) = now() - channel.started < 86400000 && maxOf(channel.tx, channel.rx) < (1L shl 20) - 1 && channel.bytesUsed + extra <= (1L shl 30)
    private fun prune() { pending.entries.removeAll { now() - it.value.created > 15000 }; candidates.entries.removeAll { now() - it.value.created > 15000 } }
    private fun activate(channel: Channel) {
        if (!active.containsKey(channel.peer) && active.size >= 128) active.remove(active.minBy { it.value.created }.key)
        channel.created = now(); active[channel.peer] = channel
    }
    private fun unsigned(value: JSONObject) = JSONObject(value.toString()).apply { remove("sig") }
    private fun bytes(value: Any) = SessionCrypto.canonical(value).toByteArray(Charsets.UTF_8)
    private fun digest(value: Any) = MessageDigest.getInstance("SHA-384").digest(bytes(value))
    private fun sign(value: JSONObject): JSONObject = value.put("sig", SessionCrypto.b64(identity.sign("asius-session-xwing-v1\n".toByteArray() + bytes(value))))
    private fun hello(kind: String, peer: String, kem: ByteArray) = JSONObject().put("v", Protocols.SESSION).put("type", kind).put("from", identity.publicKey).put("to", peer)
        .put("transport", transport).put("nonce", SessionCrypto.b64(SessionCrypto.random(32))).put("kem", SessionCrypto.b64(kem)).put("key", identity.signingPublicKey)
    @Synchronized fun begin(peer: String): JSONObject {
        SessionCrypto.unbase58(peer); prune(); check(pending.size < 32) { "Too many pending sessions" }
        val key = PqCrypto.ephemeral(); val hello = sign(hello("hello", peer, key.publicKey))
        pending[peer] = Pending(hello, key, now())
        return hello
    }
    private fun derive(hello: JSONObject, welcome: JSONObject, shared: ByteArray, initiator: Boolean): Channel {
        val salt = digest(JSONArray().put(unsigned(hello)).put(unsigned(welcome)))
        val forward = PqCrypto.hkdf(shared, salt, "asius-session-xwing-v1:initiator".toByteArray())
        val reverse = PqCrypto.hkdf(shared, salt, "asius-session-xwing-v1:responder".toByteArray())
        return Channel(SessionCrypto.b64(salt), (if (initiator) welcome else hello).getString("from"), if (initiator) forward else reverse, if (initiator) reverse else forward, created = now())
    }
    @Synchronized fun encrypt(peer: String, text: String): JSONObject {
        val channel = active[peer] ?: error("Session is not ready")
        val size = text.toByteArray(Charsets.UTF_8).size
        check(usable(channel, size)) { "Session key usage limit reached" }
        channel.bytesUsed += size
        channel.created = now()
        val header = JSONObject().put("v", Protocols.SESSION).put("type", "data").put("from", identity.publicKey).put("to", peer).put("transport", transport).put("sid", channel.sid).put("n", ++channel.tx)
        return EncryptedMessage.encrypt(channel.send, header, text)
    }
    @Synchronized fun receive(message: JSONObject): Result {
        prune()
        val peer = message.getString("from")
        if (message.optString("type") == "status") {
            val channel = active[peer] ?: error("Status session is not ready")
            require(transport == "web" && usable(channel))
            return Result(peer, text = (channel.status ?: error("Status key is missing")).receive(message, now()), ready = true)
        }
        require(message.getInt("v") == Protocols.SESSION && message.getString("to") == identity.publicKey && message.getString("transport") == transport && peer != identity.publicKey) { "Invalid session context" }
        SessionCrypto.unbase58(peer)
        val type = message.getString("type")
        if (type == "data") {
            val sid = message.getString("sid")
            val channel = active[peer]?.takeIf { it.sid == sid } ?: candidates[sid] ?: error("Unknown session")
            val count = message.get("n")
            require(count is Number && count.toDouble() == count.toLong().toDouble()) { "Invalid counter" }
            val n = count.toLong()
            require(channel.peer == peer && n > channel.rx && usable(channel)) { "Replayed session counter" }
            val text = EncryptedMessage.decrypt(channel.receive, message)
            val size = text.toByteArray(Charsets.UTF_8).size
            check(usable(channel, size)) { "Session key usage limit reached" }
            channel.bytesUsed += size
            channel.rx = n; activate(channel); candidates.entries.removeAll { it.value.peer == peer }
            val body = runCatching { JSONObject(text) }.getOrNull()
            if (body?.optString("type") == "status-key") {
                require(transport == "web")
                channel.status = StatusStream(body, now())
                val baseline = body.optJSONObject("baseline")?.let { JSONObject().put("type", "event").put("name", "liveState").put("payload", it).toString() }
                return Result(peer, text = baseline, ready = true)
            }
            return Result(peer, text = text, ready = true)
        }
        require(type in listOf("hello", "welcome") && SessionCrypto.unb64(message.getString("nonce")).size == 32 && SessionCrypto.unb64(message.getString("kem")).size == (if (type == "hello") 1216 else 1120)) { "Invalid handshake" }
        require(SessionCrypto.verify(peer, message.getString("key"), "asius-session-xwing-v1\n".toByteArray() + bytes(unsigned(message)), SessionCrypto.unb64(message.getString("sig")))) { "Invalid handshake signature" }
        if (type == "hello") {
            check(candidates.size < 32) { "Too many pending sessions" }
            val (shared, ciphertext) = PqCrypto.encapsulate(SessionCrypto.unb64(message.getString("kem")))
            try {
                val welcome = sign(hello("welcome", peer, ciphertext).put("hello", SessionCrypto.b64(digest(unsigned(message)))))
                val channel = derive(message, welcome, shared, false); candidates[channel.sid] = channel
                return Result(peer, reply = welcome)
            } finally { shared.fill(0) }
        }
        val waiting = pending[peer] ?: error("Unsolicited handshake response")
        require(message.getString("hello") == SessionCrypto.b64(digest(unsigned(waiting.hello)))) { "Handshake mismatch" }
        val shared = waiting.key.decapsulate(SessionCrypto.unb64(message.getString("kem")))
        try { activate(derive(waiting.hello, message, shared, true)); pending.remove(peer) } finally { shared.fill(0) }
        return Result(peer, ready = true)
    }
}
