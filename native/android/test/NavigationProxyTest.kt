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

class NavigationProxyTest {
    private val id = "a".repeat(32)
    private val lease = "b".repeat(32)
    private val path = "/v1/nav/directions/v5/mapbox/driving-traffic/24,59;25,60?steps=true"

    @Test fun nativeSessionForwardsWithoutUiAndDeduplicatesSnapshots() = runBlocking {
        val data = JSONObject().put("routes", JSONArray()).put("padding", Base64.getEncoder().encodeToString(ByteArray(16000).also { Random(1).nextBytes(it) })).toString().toByteArray()
        val output = ByteArrayOutputStream()
        var claims = 0; var fetches = 0
        val complete = CompletableDeferred<Unit>()
        val proxy = NavigationProxy({ peer, method, params ->
            assertEquals("device", peer)
            when (method) {
                "claimNavigationRequest" -> { claims++; JSONObject().put("accepted", true).put("authorization", "Bearer device.proof.signature").put("lease", lease).put("path", path) }
                "writeNavigationResponse" -> {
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
        }, { requested, authorization ->
            assertEquals("Bearer device.proof.signature", authorization)
            assertEquals(path, requested); fetches++
            JSONObject().put("status", 200).put("body", SessionCrypto.b64(data))
        })
        repeat(20) { proxy.update("device", JSONArray().put(id), this) }
        withTimeout(3000) { complete.await() }
        assertEquals(1, claims); assertEquals(1, fetches)
        assertArrayEquals(data, GZIPInputStream(output.toByteArray().inputStream()).readBytes())
    }

    @Test fun offlineAppReleasesClaim() = runBlocking {
        val released = CompletableDeferred<Unit>()
        val proxy = NavigationProxy({ _, method, _ ->
            if (method == "claimNavigationRequest") JSONObject().put("accepted", true).put("authorization", "Bearer device.proof.signature").put("lease", lease).put("path", path)
            else { assertEquals("releaseNavigationRequest", method); released.complete(Unit); JSONObject().put("released", true) }
        }, { _, _ -> throw IllegalStateException("Offline") })
        proxy.update("device", JSONArray().put(id), this)
        withTimeout(3000) { released.await() }
    }

    @Test fun rejectsMapTilesAndOtherHosts() {
        assertTrue(NavigationProxy.validPath(path))
        for (path in listOf("https://example.com/", "/v1/nav/maps/v4/roads/1/2/3.pbf?", "/v1/nav/../../storage?", "$path#fragment")) {
            assertFalse(NavigationProxy.validPath(path))
        }
    }
}
