package ai.asius.app.core

import java.security.MessageDigest
import java.security.SecureRandom
import org.bouncycastle.crypto.digests.SHA384Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.ParametersWithRandom
import org.bouncycastle.pqc.crypto.mldsa.*
import org.bouncycastle.pqc.crypto.xwing.*
import org.bouncycastle.crypto.prng.FixedSecureRandom

/** Pinned native PQ provider. No private keys cross the UI bridge. */
internal object PqCrypto {
    fun hkdf(secret: ByteArray, salt: ByteArray, info: ByteArray, length: Int = 32): ByteArray =
        ByteArray(length).also { output -> HKDFBytesGenerator(SHA384Digest()).run {
            init(HKDFParameters(secret, salt, info)); generateBytes(output, 0, output.size)
        } }
    fun derive(root: ByteArray, context: String, length: Int): ByteArray {
        require(root.size == 64) { "Identity requires a 64-byte root secret" }
        return hkdf(root, "asius-root-keys-v1".toByteArray(), context.toByteArray(), length)
    }
    fun identity(publicKey: ByteArray): String {
        require(publicKey.size == 1952) { "Invalid signing public key" }
        return SessionCrypto.base58(MessageDigest.getInstance("SHA-256").digest("asius-identity-v1\u0000ML-DSA-65\u0000".toByteArray() + publicKey))
    }
    class SigningKey(root: ByteArray) {
        private val key = derive(root, "identity:ML-DSA-65", 32).let { seed ->
            try { MLDSAPrivateKeyParameters(MLDSAParameters.ml_dsa_65, seed) } finally { seed.fill(0) }
        }
        val publicKey: ByteArray get() = key.publicKey
        fun sign(message: ByteArray): ByteArray = MLDSASigner().run {
            init(true, ParametersWithRandom(key, SecureRandom())); update(message, 0, message.size); generateSignature()
        }
    }
    fun verify(identity: String, publicKey: ByteArray, signature: ByteArray, message: ByteArray): Boolean {
        if (publicKey.size != 1952 || signature.size != 3309 || identity(publicKey) != identity) return false
        return MLDSASigner().run {
            init(false, MLDSAPublicKeyParameters(MLDSAParameters.ml_dsa_65, publicKey))
            update(message, 0, message.size); verifySignature(signature)
        }
    }
    class KemKey(seed: ByteArray) {
        private val key: XWingPrivateKeyParameters
        val publicKey: ByteArray
        init {
            require(seed.size == 32) { "Invalid X-Wing seed" }
            // The root-derived seed supplies exactly the provider's 32 keygen bytes.
            val pair = XWingKeyPairGenerator().run {
                init(XWingKeyGenerationParameters(FixedSecureRandom(seed)))
                generateKeyPair()
            }
            key = pair.private as XWingPrivateKeyParameters
            publicKey = (pair.public as XWingPublicKeyParameters).encoded
        }
        fun decapsulate(ciphertext: ByteArray): ByteArray {
            require(ciphertext.size == 1120) { "Invalid X-Wing ciphertext" }
            return XWingKEMExtractor(key).extractSecret(ciphertext)
        }
    }
    fun recordingKey(root: ByteArray): KemKey = derive(root, "recording:X-Wing", 32).let { seed ->
        try { KemKey(seed) } finally { seed.fill(0) }
    }
    fun ephemeral(): KemKey = SessionCrypto.random(32).let { seed -> try { KemKey(seed) } finally { seed.fill(0) } }
    fun decodeKemPublic(raw: ByteArray): XWingPublicKeyParameters {
        require(raw.size == 1216) { "Invalid recording public key" }
        // FIPS 203 modulus check for the encoded polynomial vector.
        for (i in 0 until 1152 step 3) {
            val a = raw[i].toInt() and 255; val b = raw[i + 1].toInt() and 255; val c = raw[i + 2].toInt() and 255
            require((a or ((b and 15) shl 8)) < 3329 && ((b ushr 4) or (c shl 4)) < 3329) { "Invalid recording public key" }
        }
        return XWingPublicKeyParameters(raw)
    }
    fun encapsulate(publicKey: ByteArray): Pair<ByteArray, ByteArray> {
        val result = XWingKEMGenerator(SecureRandom()).generateEncapsulated(decodeKemPublic(publicKey))
        try { return Pair(result.secret, result.encapsulation) } finally { result.destroy() }
    }
}
