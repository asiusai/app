package ai.asius.app.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Fixtures were produced by app/src/device/crypto.ts and app/src/bluetooth-framing.ts. */
class ProtocolTest {
    @Test fun authenticatedHttpRejectsUnsupportedDestinationsBeforeSending() = kotlinx.coroutines.runBlocking {
        val http = AuthenticatedHttp(SessionCrypto(SessionCrypto.random(64)))
        for ((service, path, method) in listOf(
            Triple("navigation", "https://example.com/v1/nav/search", "GET"),
            Triple("navigation", "//example.com/v1/nav/search", "GET"),
            Triple("navigation", "/v1/nav/../../other", "GET"),
            Triple("navigation", "/v1/nav/search#fragment", "GET"),
            Triple("turn", "/v1/turn/credentials", "GET"),
            Triple("storage", "/v1/device/routes", "PATCH"),
            Triple("storage", "/other/device/routes", "DELETE"),
            Triple("other", "/v1/routes", "GET"))) {
            try { http.request(service, path, method, null); fail("Unsupported request succeeded: $service $method $path") }
            catch (_: IllegalArgumentException) {} catch (_: IllegalStateException) {}
        }
    }

    @Test fun pythonDeviceInteroperability() {
        val origin = System.getenv("ASIUS_SESSION_TEST_URL")
        org.junit.Assume.assumeTrue("Start the loopback Python protocol harness", origin != null)
        fun post(path: String, body: JSONObject): Pair<Int, JSONObject> {
            val connection = java.net.URL(origin + path).openConnection() as java.net.HttpURLConnection
            connection.requestMethod = "POST"; connection.doOutput = true
            connection.connectTimeout = 5000; connection.readTimeout = 5000
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray()) }
            val status = connection.responseCode
            val stream = if (status == 200) connection.inputStream else connection.errorStream
            val result = stream.bufferedReader().use { JSONObject(it.readText()) }; connection.disconnect()
            return status to result
        }
        val device = post("/session", JSONObject().put("transport", "bluetooth")).second
        val peer = device.getString("publicKey"); val path = "/wire/" + device.getString("id")
        val client = SecureSession(SessionCrypto(SessionCrypto.random(64)), "bluetooth")
        fun exchange(wire: JSONObject): JSONObject = post(path, wire).let { assertEquals(200, it.first); it.second.getJSONObject("wire") }
        client.receive(exchange(client.begin(peer)))
        for (text in listOf("Hello, Tallinn - õäöü", "x".repeat(10000))) {
            val wire = client.encrypt(peer, text)
            assertEquals(text, client.receive(exchange(wire)).text)
            assertEquals(400, post(path, wire).first)
        }
        val valid = client.encrypt(peer, "still connected")
        assertEquals(400, post(path, JSONObject(valid.toString()).put("n", 500)).first)
        assertEquals("still connected", client.receive(exchange(valid)).text)
    }
    @Test fun recordingEnvelopesOpenWithoutExportingIdentity() {
        for (name in listOf("recording.json", "recording-device.json")) {
            val f = JSONObject(javaClass.getResource("/$name")!!.readText())
            val key = RecordingKeys(SessionCrypto.unb64(f.getString("root")))
            val document = f.getJSONObject("document")
            assertArrayEquals(SessionCrypto.unb64(f.getString("contentKey")), key.unwrap(document, "interop-key", f.getString("recipient")))
            assertThrows(Exception::class.java) { key.unwrap(document, "interop-key", SessionCrypto(SessionCrypto.random(64)).publicKey) }
            assertThrows(Exception::class.java) { RecordingKeys(SessionCrypto.random(64)).unwrap(document, "interop-key", f.getString("recipient")) }
            document.put("version", 2)
            assertThrows(IllegalArgumentException::class.java) { key.unwrap(document, "interop-key", f.getString("recipient")) }
        }
    }
    private fun fixture() = JSONObject(javaClass.getResource("/protocol.json")!!.readText())
    private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    @Test fun ephemeralSessionsRejectReplayAndConfirmBothDirections() {
        val alice = SessionCrypto(SessionCrypto.random(64)); val bob = SessionCrypto(SessionCrypto.random(64))
        val a = SecureSession(alice, "bluetooth"); val b = SecureSession(bob, "bluetooth")
        val hello = a.begin(bob.publicKey)
        assertThrows(IllegalArgumentException::class.java) { b.receive(JSONObject(hello.toString()).put("v", 6)) }
        for (offset in listOf(0, 1184)) {
            val kem = SessionCrypto.unb64(hello.getString("kem"))
            kem[offset] = (kem[offset].toInt() xor 1).toByte()
            assertThrows(IllegalArgumentException::class.java) { b.receive(JSONObject(hello.toString()).put("kem", SessionCrypto.b64(kem))) }
        }
        a.receive(b.receive(hello).reply!!)
        val first = a.encrypt(bob.publicKey, "hello")
        assertEquals("hello", b.receive(first).text)
        assertThrows(IllegalArgumentException::class.java) { b.receive(first) }
        val replay = b.receive(hello).reply!!
        assertThrows(IllegalStateException::class.java) { a.receive(replay) }
        assertEquals("second", b.receive(a.encrypt(bob.publicKey, "second")).text)
        assertEquals("reply", a.receive(b.encrypt(alice.publicKey, "reply")).text)
        b.clear()
        assertThrows(IllegalStateException::class.java) { b.receive(a.encrypt(bob.publicKey, "stale")) }
    }
    @Test fun expiredSessionsRequireNewKeys() {
        var now = 100000L
        val alice = SessionCrypto(SessionCrypto.random(64)); val bob = SessionCrypto(SessionCrypto.random(64))
        val a = SecureSession(alice, "web", { now }); val b = SecureSession(bob, "web", { now })
        a.receive(b.receive(a.begin(bob.publicKey)).reply!!)
        b.receive(a.encrypt(bob.publicKey, "confirm"))
        val delayed = a.encrypt(bob.publicKey, "delayed")
        now += 86400000
        assertFalse(a.ready(bob.publicKey))
        assertThrows(IllegalStateException::class.java) { a.encrypt(bob.publicKey, "expired") }
        assertThrows(IllegalArgumentException::class.java) { b.receive(delayed) }
        a.receive(b.receive(a.begin(bob.publicKey)).reply!!)
        assertEquals("fresh", b.receive(a.encrypt(bob.publicKey, "fresh")).text)
    }
    @Test fun handshakeCannotCrossTransports() {
        val alice = SessionCrypto(SessionCrypto.random(64)); val bob = SessionCrypto(SessionCrypto.random(64))
        val hello = SecureSession(alice, "web").begin(bob.publicKey)
        assertThrows(IllegalArgumentException::class.java) { SecureSession(bob, "bluetooth").receive(hello) }
    }
    @Test fun framesMatchBrowserAndRecoverAfterLoss() {
        val f = fixture()
        val encoded = BleFrames.encode(f.getString("plaintext").toByteArray(), 20, 1234)
        val expected = f.getJSONArray("frames")
        assertEquals(expected.length(), encoded.size)
        encoded.forEachIndexed { i, bytes -> assertArrayEquals(hex(expected.getString(i)), bytes) }
        val parser = BleFrames.Assembler()
        assertNull(parser.feed(encoded[1]))
        assertNull(parser.feed(encoded[0]))
        assertThrows(IllegalStateException::class.java) { parser.feed(encoded[2]) }
        var result: ByteArray? = null
        for (frame in encoded) result = parser.feed(frame)
        assertEquals(f.getString("plaintext"), String(result!!))
        assertArrayEquals(byteArrayOf(), parser.feed(BleFrames.encode(byteArrayOf(), 20).single()))
    }
    private fun signToken(signer: SessionCrypto, data: JSONObject): String {
        val header = SessionCrypto.b64(JSONObject().put("alg", "ML-DSA-65").put("typ", "JWT").put("key", signer.signingPublicKey).toString().toByteArray())
        val body = SessionCrypto.b64(data.toString().toByteArray())
        val message = "$header.$body"
        return "$message.${SessionCrypto.b64(signer.sign(message.toByteArray()))}"
    }
    @Test fun pairingTokensRequireValidSignatureAndClaims() {
        val signer = SessionCrypto(ByteArray(64) { it.toByte() })
        val other = SessionCrypto(ByteArray(64) { (it + 32).toByte() })
        val valid = JSONObject().put("type", "pair").put("to", signer.publicKey).put("jti", "a".repeat(36))
        assertEquals(signer.publicKey, SessionCrypto.verifyToken(signToken(signer, valid), signer.publicKey).getString("to"))
        assertThrows(IllegalArgumentException::class.java) { SessionCrypto.verifyToken(signToken(signer, valid), other.publicKey) }
        assertThrows(IllegalArgumentException::class.java) { SessionCrypto.verifyToken(signToken(signer, JSONObject().put("type", "navigation").put("to", signer.publicKey).put("jti", "a".repeat(36))), signer.publicKey) }
        assertThrows(IllegalArgumentException::class.java) { SessionCrypto.verifyToken(signToken(signer, JSONObject().put("type", "pair").put("to", signer.publicKey).put("jti", "short")), signer.publicKey) }
    }
    @Test fun canonicalJsonPreservesLiteralBackslashSlashAndControlEscapes() {
        val value = JSONObject()
            .put("a/b", "x\\/y")
            .put("k\\/1", "a/b")
            .put("ctrl", "\"\\\b\u000C\n\r\t\u0000\u001f")
        assertEquals("{\"a/b\":\"x\\\\/y\",\"ctrl\":\"\\\"\\\\\\b\\f\\n\\r\\t\\u0000\\u001f\",\"k\\\\/1\":\"a/b\"}", SessionCrypto.canonical(value))
    }
}
