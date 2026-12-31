package ai.asius.app.core

import java.math.BigInteger
import java.security.SecureRandom
import org.bouncycastle.util.encoders.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Persistent signing identity. Private key storage stays inside the native core. */
class SessionCrypto(private val seed: ByteArray) {
    init { require(seed.size == 64) { "Invalid app key" } }
    private val signingKey = PqCrypto.SigningKey(seed)
    val publicKey = PqCrypto.identity(signingKey.publicKey)
    val signingPublicKey get() = b64(signingKey.publicKey)
    val privateKey get() = b64(seed)

    fun sign(bytes: ByteArray): ByteArray = signingKey.sign(bytes)

    companion object {
        private const val ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
        private val FIFTY_EIGHT = BigInteger.valueOf(58)
        private val secureRandom = SecureRandom()
        private val BASE58_DECODE = IntArray(128) { -1 }.apply {
            for (i in ALPHABET.indices) this[ALPHABET[i].code] = i
        }
        fun random(size: Int) = ByteArray(size).also { secureRandom.nextBytes(it) }
        fun b64(bytes: ByteArray): String = Base64.toBase64String(bytes).trimEnd('=').replace('+', '-').replace('/', '_')
        fun unb64(text: String): ByteArray = Base64.decode(text.replace('-', '+').replace('_', '/').padEnd((text.length + 3) / 4 * 4, '='))
        private fun fixed(value: BigInteger): ByteArray {
            val raw = value.toByteArray()
            val out = ByteArray(32)
            if (raw.size >= 32) System.arraycopy(raw, raw.size - 32, out, 0, 32)
            else System.arraycopy(raw, 0, out, 32 - raw.size, raw.size)
            return out
        }
        fun base58(bytes: ByteArray): String {
            require(bytes.size == 32)
            var n = BigInteger(1, bytes)
            val result = StringBuilder(44)
            while (n.signum() > 0) { val qr = n.divideAndRemainder(FIFTY_EIGHT); result.append(ALPHABET[qr[1].toInt()]); n = qr[0] }
            while (result.length < 44) result.append('1')
            return result.reverse().toString()
        }
        fun unbase58(text: String): ByteArray {
            require(text.length == 44) { "Invalid app key length" }
            var n = BigInteger.ZERO
            for (i in 0 until text.length) {
                val code = text[i].code
                val digit = if (code < 128) BASE58_DECODE[code] else -1
                require(digit >= 0)
                n = n.multiply(FIFTY_EIGHT).add(BigInteger.valueOf(digit.toLong()))
            }
            require(n.bitLength() <= 256)
            return fixed(n)
        }
        fun verify(peer: String, publicKey: String, data: ByteArray, signature: ByteArray): Boolean =
            PqCrypto.verify(peer, unb64(publicKey), signature, data)
        fun verifyToken(token: String, peer: String): JSONObject {
            val parts = token.split('.')
            require(parts.size == 3)
            val header = JSONObject(String(unb64(parts[0])))
            require(header.getString("alg") == "ML-DSA-65")
            require(verify(peer, header.getString("key"), "${parts[0]}.${parts[1]}".toByteArray(), unb64(parts[2]))) { "Invalid pairing signature" }
            val body = JSONObject(String(unb64(parts[1])))
            require(body.optString("type") == "pair" && body.getString("to") == peer && body.getString("jti").length in 32..128) { "Invalid pairing invitation" }
            return body // The issuer enforces monotonic expiry and single use.
        }
        private fun appendQuoted(out: StringBuilder, value: String) {
            out.append('"')
            for (i in 0 until value.length) {
                val ch = value[i]
                when (ch) {
                    '"' -> out.append("\\\"")
                    '\\' -> out.append("\\\\")
                    '\b' -> out.append("\\b")
                    '\u000C' -> out.append("\\f")
                    '\n' -> out.append("\\n")
                    '\r' -> out.append("\\r")
                    '\t' -> out.append("\\t")
                    else -> if (ch.code < 0x20) out.append("\\u%04x".format(ch.code)) else out.append(ch)
                }
            }
            out.append('"')
        }
        private fun appendCanonical(out: StringBuilder, value: Any?) {
            when (value) {
                null, JSONObject.NULL -> out.append("null")
                is JSONObject -> {
                    out.append('{')
                    val keys = ArrayList<String>(value.length())
                    val iter = value.keys()
                    while (iter.hasNext()) keys.add(iter.next())
                    keys.sort()
                    for (i in 0 until keys.size) {
                        if (i > 0) out.append(',')
                        val key = keys[i]
                        appendQuoted(out, key)
                        out.append(':')
                        appendCanonical(out, value.get(key))
                    }
                    out.append('}')
                }
                is JSONArray -> {
                    out.append('[')
                    for (i in 0 until value.length()) {
                        if (i > 0) out.append(',')
                        appendCanonical(out, value.get(i))
                    }
                    out.append(']')
                }
                is String -> appendQuoted(out, value)
                else -> out.append(value.toString())
            }
        }
        fun canonical(value: Any?): String = StringBuilder(128).apply { appendCanonical(this, value) }.toString()
    }
}
