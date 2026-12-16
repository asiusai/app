package ai.asius.app.core

import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.Random
import java.util.zip.GZIPInputStream

class HttpProxyTest {
    private val id = "a".repeat(32)
    private val lease = "b".repeat(32)
    private val url = "https://api.asius.ai/v1/nav/directions?from=24,59&to=25,60&alternatives=true"

    @Test fun nativeSessionForwardsWithoutUiAndDeduplicatesSnapshots() = runBlocking {
        val data = JSONObject().put("routes", JSONArray()).put("padding", Base64.getEncoder().encodeToString(ByteArray(16000).also { Random(1).nextBytes(it) })).toString().toByteArray()
        val output = ByteArrayOutputStream()
        var claims = 0; var fetches = 0
        val complete = CompletableDeferred<Unit>()
        val proxy = HttpProxy({ peer, method, params ->
            assertEquals("device", peer)
            when (method) {
                "claimHttpRequest" -> {
                    claims++
                    JSONObject().put("accepted", true).put("lease", lease).put("method", "GET").put("url", url)
                        .put("headers", JSONObject().put("Authorization", "Asius deviceproof"))
                }
                "sendHttpResponse" -> {
                    assertEquals(id, params.getString("requestId")); assertEquals(lease, params.getString("lease"))
                    assertEquals(output.size(), params.getInt("offset"))
                    val bytes = Base64.getDecoder().decode(params.getString("chunk")); assertTrue(bytes.size <= 3072)
                    output.write(bytes)
                    val done = output.size() == params.getInt("total")
                    if (done) {
                        assertEquals(params.getString("digest"), MessageDigest.getInstance("SHA-256").digest(output.toByteArray()).joinToString("") { "%02x".format(it) })
                        complete.complete(Unit)
                    }
                    JSONObject().put("nextOffset", output.size()).put("done", done)
                }
                else -> error("Unexpected request: $method")
            }
        }, { method, requested, headers, body ->
            assertEquals("GET", method)
            assertEquals("Asius deviceproof", headers["Authorization"])
            assertEquals(url, requested)
            assertNull(body)
            fetches++
            Pair(200, data)
        })
        repeat(20) { proxy.update("device", JSONArray().put(id), this) }
        withTimeout(3000) { complete.await() }
        assertEquals(1, claims); assertEquals(1, fetches)
        assertArrayEquals(data, GZIPInputStream(output.toByteArray().inputStream()).readBytes())
    }

    @Test fun offlineAppCancelsClaim() = runBlocking {
        val cancelled = CompletableDeferred<Unit>()
        val proxy = HttpProxy({ _, method, params ->
            if (method == "claimHttpRequest") {
                JSONObject().put("accepted", true).put("lease", lease).put("method", "GET").put("url", url)
            } else {
                assertEquals("sendHttpResponse", method)
                assertTrue(params.getBoolean("cancel"))
                cancelled.complete(Unit)
                JSONObject().put("cancelled", true)
            }
        }, { _, _, _, _ -> throw IllegalStateException("Offline") })
        proxy.update("device", JSONArray().put(id), this)
        withTimeout(3000) { cancelled.await() }
    }

    @Test fun rejectsNonHttpsUrls() {
        assertTrue(HttpProxy.validUrl(url))
        assertTrue(HttpProxy.validUrl("https://example.com/custom/path"))
        for (invalid in listOf("http://example.com/", "file:///etc/passwd", "/v1/nav/search?q=a", "not-a-url")) {
            assertFalse(HttpProxy.validUrl(invalid))
        }
    }
}
