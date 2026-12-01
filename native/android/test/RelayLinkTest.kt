package ai.asius.app.core

import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RelayLinkTest {
    @Test fun localRoomAdmissionAndPrivateRouting() = runBlocking {
        val url = System.getenv("ASIUS_RELAY_TEST_URL")
        org.junit.Assume.assumeTrue("Start the loopback relay", url != null)
        require(java.net.URI(url).host in setOf("127.0.0.1", "localhost", "::1"))
        val http = OkHttpClient()
        val owner = SessionCrypto(SessionCrypto.random(64)); val phone = SessionCrypto(SessionCrypto.random(64))
        val host = RelayLink(this, http, owner, url!!); val client = RelayLink(this, http, phone, url)
        val request = CompletableDeferred<JSONObject>(); val response = CompletableDeferred<JSONObject>()
        host.onMessage = { request.complete(it) }; client.onMessage = { response.complete(it) }
        try {
            host.join(owner.publicKey, "test invitation", handoff = true)
            client.join(owner.publicKey, "test invitation", handoff = true)
            assertTrue(client.send(JSONObject().put("type", "peer").put("from", phone.publicKey).put("to", owner.publicKey).put("payload", "opaque request")))
            assertEquals("opaque request", withTimeout(5000) { request.await() }.getString("payload"))
            assertTrue(host.send(JSONObject().put("type", "peer").put("from", owner.publicKey).put("to", phone.publicKey).put("payload", "opaque reply")))
            assertEquals("opaque reply", withTimeout(5000) { response.await() }.getString("payload"))
            host.close()
            withTimeout(5000) { while (client.connected(owner.publicKey)) delay(10) }
        } finally { client.close(); host.close(); http.dispatcher.executorService.shutdown(); http.connectionPool.evictAll() }
    }
}
