package ai.asius.app.core

import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/** The containing private session owns this RAM-only status receiver. */
internal class StatusStream(body: JSONObject, now: Long) {
    private val epoch = body.getString("epoch")
    private val key = SessionCrypto.unb64(body.getString("key"))
    private val mac = SessionCrypto.unb64(body.getString("mac"))
    private var counter = body.getLong("after")
    private var used = 0L
    private val until = now + (body.getDouble("expires") * 1000).toLong()
    init {
        require(SessionCrypto.unb64(epoch).size == 16 && key.size == 32 && mac.size == 32)
        require(body.get("after") is Number && body.getDouble("after") == counter.toDouble() && counter in 0 until (1L shl 20))
        require(body.getDouble("expires").isFinite() && body.getDouble("expires") > 0 && body.getDouble("expires") <= 86400)
    }
    fun receive(message: JSONObject, now: Long): String {
        val n = message.getLong("n")
        require(message.get("n") is Number && message.getDouble("n") == n.toDouble() && n > counter && n < (1L shl 20) && now < until)
        require(message.getInt("v") == Protocols.STATUS && message.getString("type") == "status" && message.getString("epoch") == epoch)
        val packet = JSONObject(message.toString()).apply { remove("tag") }
        val expected = Mac.getInstance("HmacSHA384").run {
            init(SecretKeySpec(mac, "HmacSHA384"))
            doFinal(("asius-status-v1\n" + SessionCrypto.canonical(packet)).toByteArray(Charsets.UTF_8)).copyOf(32)
        }
        require(MessageDigest.isEqual(expected, SessionCrypto.unb64(message.getString("tag")))) { "Invalid status authentication" }
        val header = JSONObject().apply { for (field in listOf("v", "type", "from", "epoch", "n")) put(field, message.get(field)) }
        val nonce = java.nio.ByteBuffer.allocate(12).putLong(0).putInt(n.toInt()).array()
        val plain = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            updateAAD(SessionCrypto.canonical(header).toByteArray(Charsets.UTF_8))
            doFinal(SessionCrypto.unb64(message.getString("ciphertext")))
        }
        require(used + plain.size <= (1L shl 30)) { "Status key usage limit reached" }
        val text = Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(plain)).toString()
        val body = JSONObject(text)
        require(body.optString("type") == "event" && body.optString("name") == "liveState")
        counter = n; used += plain.size
        return text
    }
}
