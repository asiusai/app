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
        fun random(size: Int) = ByteArray(size).also { SecureRandom().nextBytes(it) }
        fun b64(bytes: ByteArray): String = Base64.toBase64String(bytes).trimEnd('=').replace('+', '-').replace('/', '_')
        fun unb64(text: String): ByteArray = Base64.decode(text.replace('-', '+').replace('_', '/').padEnd((text.length + 3) / 4 * 4, '='))
        private fun fixed(value: BigInteger): ByteArray = value.toByteArray().takeLast(32).toByteArray().let { ByteArray(32 - it.size) + it }
        fun base58(bytes: ByteArray): String {
            require(bytes.size == 32)
            var n = BigInteger(1, bytes)
            val result = StringBuilder()
            while (n.signum() > 0) { val qr = n.divideAndRemainder(BigInteger.valueOf(58)); result.append(ALPHABET[qr[1].toInt()]); n = qr[0] }
            return result.reverse().toString().padStart(44, '1')
        }
        fun unbase58(text: String): ByteArray {
            require(text.length == 44) { "Invalid app key length" }
            var n = BigInteger.ZERO
            for (char in text) { val digit = ALPHABET.indexOf(char); require(digit >= 0); n = n * BigInteger.valueOf(58) + BigInteger.valueOf(digit.toLong()) }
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
        private fun quote(value: String): String = buildString(value.length + 2) {
            append('"')
            for (ch in value) {
                when (ch) {
                    '"' -> append("\\\"")
                    '\\' -> append("\\\\")
                    '\b' -> append("\\b")
                    '\u000C' -> append("\\f")
                    '\n' -> append("\\n")
                    '\r' -> append("\\r")
                    '\t' -> append("\\t")
                    else -> if (ch.code < 0x20) append("\\u%04x".format(ch.code)) else append(ch)
                }
            }
            append('"')
        }
        fun canonical(value: Any?): String = when (value) {
            null, JSONObject.NULL -> "null"
            is JSONObject -> value.keys().asSequence().sorted().joinToString(",", "{", "}") { quote(it) + ":" + canonical(value.get(it)) }
            is JSONArray -> (0 until value.length()).joinToString(",", "[", "]") { canonical(value.get(it)) }
            is String -> quote(value)
            else -> value.toString()
        }
    }
}
