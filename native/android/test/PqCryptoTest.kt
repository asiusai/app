package ai.asius.app.core

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class PqCryptoTest {
    private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    @Test fun upstreamXWingVectors() {
        val vectors = JSONArray(javaClass.getResource("/xwing.json")!!.readText())
        for (i in 0 until vectors.length()) {
            val vector = vectors.getJSONObject(i)
            val key = PqCrypto.KemKey(hex(vector.getString("seed")))
            val ciphertext = hex(vector.getString("ct")); val secret = hex(vector.getString("ss"))
            assertArrayEquals(hex(vector.getString("pk")), key.publicKey)
            assertArrayEquals(secret, key.decapsulate(ciphertext))
            val generated = PqCrypto.encapsulate(key.publicKey)
            assertArrayEquals(generated.first, key.decapsulate(generated.second))
            for (offset in listOf(0, 1088)) {
                val changed = ciphertext.copyOf(); changed[offset] = (changed[offset].toInt() xor 1).toByte()
                assertFalse(secret.contentEquals(key.decapsulate(changed)))
            }
            assertThrows(Exception::class.java) { key.decapsulate(ciphertext.copyOf(ciphertext.size - 1)) }
            val lowOrderCiphertext = ciphertext.copyOf().also { it.fill(0, 1088) }
            assertThrows(Exception::class.java) { key.decapsulate(lowOrderCiphertext) }
            val lowOrderPublic = key.publicKey.copyOf().also { it.fill(0, 1184) }
            assertThrows(Exception::class.java) { PqCrypto.encapsulate(lowOrderPublic) }
            val invalidPqPublic = key.publicKey.copyOf().also { it.fill(255.toByte(), 0, 1152) }
            assertThrows(Exception::class.java) { PqCrypto.encapsulate(invalidPqPublic) }
        }
    }
}
