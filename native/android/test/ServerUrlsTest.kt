package ai.asius.app.core

import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ServerUrlsTest {
    @Test fun emptyUrlsDisableHostedServices() = runBlocking<Unit> {
        assertEquals(ServerUrls("", ""), ServerUrls.parse(JSONObject().put("api", "").put("storage", "")))
        val requests = mutableListOf<Request>()
        val client = OkHttpClient.Builder().addInterceptor { chain -> requests.add(chain.request()); error("Network must stay unused") }.build()
        val http = AuthenticatedHttp(SessionCrypto(SessionCrypto.random(64)), "", client)
        try { http.request("storage", "/v1/device/routes", "GET", null); fail("Disabled storage accepted") } catch (_: IllegalArgumentException) {}
        try { http.request("storage", "/v1/device/routes", "GET", null, requestedStorageOrigin = "https://device.example"); fail("Disabled storage override accepted") } catch (_: IllegalArgumentException) {}
        assertTrue(requests.isEmpty())
    }
    @Test fun validatesAndNormalizesOrigins() {
        assertEquals(ServerUrls("https://api.example", "https://storage.example:8443"),
            ServerUrls.parse(JSONObject().put("api", " https://API.example:443/ ").put("storage", "https://storage.example:8443/")))
        for (storage in listOf("http://storage.example", "https://user@storage.example", "https://storage.example/api",
                            "https://storage.example/../", "https://storage.example?", "https://storage.example#",
                            "https://storage.example\\other", "not a URL")) {
            try {
                ServerUrls.parse(JSONObject().put("api", "https://api.example").put("storage", storage))
                fail("Invalid storage URL accepted: $storage")
            } catch (_: IllegalArgumentException) {} catch (_: java.net.URISyntaxException) {}
        }
        assertEquals(ServerUrls(), ServerUrls.parse(null))
        assertEquals(ServerUrls(), ServerUrls.parse(JSONObject().put("relay", "wss://relay.example").put("storage", "")))
    }

    @Test fun onlyStorageRequestsUseTheCustomOrigin() = runBlocking {
        val requests = mutableListOf<Request>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            requests.add(chain.request())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body("{}".toResponseBody()).build()
        }.build()
        val identity = SessionCrypto(SessionCrypto.random(64))
        val http = AuthenticatedHttp(identity, "https://storage.example:8443", client)
        http.request("storage", "/v1/device/routes?limit=2", "GET", null)
        try { http.request("turn", "/v1/turn/credentials", "POST", null); fail("App TURN request allowed") } catch (_: IllegalStateException) {}
        assertEquals("https://storage.example:8443/v1/device/routes?limit=2", requests[0].url.toString())
        val proof = JSONObject(String(SessionCrypto.unb64(requests[0].header("Authorization")!!.removePrefix("Asius "))))
        assertEquals("asius-request-v1", proof.getString("scope"))
        assertEquals("https://storage.example:8443", proof.getString("aud"))
        assertEquals(identity.publicKey, proof.getString("identity"))
        assertEquals("/v1/device/routes?limit=2", proof.getString("path"))
        // PQ proofs include a public signing key and can exceed 8 KiB.
        val deviceProof = "Asius " + "a".repeat(12000)
        val path = "/v1/nav/search?q=Tartu&session=0123456789abcdef"
        http.request("navigation", path, "GET", null, deviceProof)
        assertEquals("https://api.asius.ai$path", requests[1].url.toString())
        assertEquals(deviceProof, requests[1].header("Authorization"))
        try { http.request("navigation", path, "GET", null); fail("App proof allowed for navigation") } catch (_: IllegalArgumentException) {}
        for (path in listOf("//elsewhere.example/v1/routes", "/v1/../../other")) {
            try { http.request("storage", path, "GET", null); fail("Invalid path accepted") } catch (_: IllegalArgumentException) {}
        }
        assertEquals(2, requests.size)
        http.request("storage", "/v1/first/routes", "GET", null, requestedStorageOrigin = "https://first.example")
        http.request("storage", "/v1/second/routes", "GET", null, requestedStorageOrigin = "https://second.example")
        assertEquals("first.example", requests[2].url.host)
        assertEquals("second.example", requests[3].url.host)
        for (origin in listOf("http://first.example", "https://first.example/path", "https://user@first.example")) {
            try { http.request("storage", "/v1/first/routes", "GET", null, requestedStorageOrigin = origin); fail("Insecure override accepted") }
            catch (_: IllegalArgumentException) {}
        }
        try { http.request("navigation", path, "GET", null, deviceProof, "https://first.example"); fail("Navigation override accepted") }
        catch (_: IllegalArgumentException) {}
        assertEquals(4, requests.size)
    }
}
