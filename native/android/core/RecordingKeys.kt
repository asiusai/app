package ai.asius.app.core

import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/** Root-derived recording key. Only decrypted content keys cross the bridge. */
class RecordingKeys(root: ByteArray) {
    private val privateKey = PqCrypto.recordingKey(root)
    val publicKey: String get() = SessionCrypto.b64(privateKey.publicKey)
    fun unwrap(document: JSONObject, keyId: String, recipient: String): ByteArray {
        require(document.getInt("v") == Protocols.STORAGE && document.getJSONArray("keys").length() in 1..64) { "Invalid access document" }
        val owner = document.getString("owner")
        val unsigned = JSONObject(document.toString()).apply { remove("signature") }
        require(SessionCrypto.verify(owner, document.getString("signingKey"), SessionCrypto.canonical(unsigned).toByteArray(), SessionCrypto.unb64(document.getString("signature")))) { "Invalid access signature" }
        val keys = document.getJSONArray("keys")
        val matches = (0 until keys.length()).map { keys.getJSONObject(it) }.filter { it.getString("id") == keyId }
        require(matches.size == 1) { "Recording key is unavailable" }
        val grants = matches.single().getJSONArray("grants")
        require(grants.length() in 1..32)
        val selected = (0 until grants.length()).map { grants.getJSONObject(it) }.filter { it.getString("to") == recipient }
        require(selected.size == 1) { "Recording access is unavailable" }
        val grant = selected.single()
        require(grant.getInt("v") == Protocols.STORAGE && grant.getString("alg") == "XWING-HKDF-SHA384-A256GCM" && grant.getString("from") == owner && grant.getString("keyId") == keyId) { "Invalid recording grant" }
        val shared = privateKey.decapsulate(SessionCrypto.unb64(grant.getString("kem")))
        val key = try { PqCrypto.hkdf(shared, "asius-data-access-xwing-v1:$owner:$keyId".toByteArray(), "$owner:$recipient".toByteArray()) } finally { shared.fill(0) }
        val iv = SessionCrypto.unb64(grant.getString("iv")); val ciphertext = SessionCrypto.unb64(grant.getString("ciphertext"))
        require(iv.size == 12 && ciphertext.size == 48) { "Invalid recording key envelope" }
        val header = JSONObject(grant.toString()).apply { remove("ciphertext"); put("owner", owner) }
        return try { Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            updateAAD(SessionCrypto.canonical(header).toByteArray()); doFinal(ciphertext)
        }.also { require(it.size == 32) } } finally { key.fill(0) }
    }
    companion object {
        fun decodePublic(value: String) = PqCrypto.decodeKemPublic(SessionCrypto.unb64(value))
    }
}
