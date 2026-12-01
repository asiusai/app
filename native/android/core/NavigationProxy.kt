package ai.asius.app.core

import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.zip.GZIPOutputStream

/** Handles device HTTP jobs without a WebView or a separate phone route. Access on Main. */
class NavigationProxy(
    private val call: suspend (String, String, JSONObject) -> JSONObject,
    private val fetch: suspend (String, String) -> JSONObject,
) {
    companion object {
        const val MAX_BYTES = 8 * 1024 * 1024
        private val idPattern = Regex("[a-f0-9]{32}")
        private val pathPattern = Regex("/v1/nav/(?:search/searchbox/v1/(?:suggest|retrieve/[a-zA-Z0-9._%=-]{1,512})|directions/v5/mapbox/driving-traffic/[-0-9.,;]+)\\?[^\\s#\\\\]*")
        fun validPath(path: String) = path.length <= 4096 && pathPattern.matches(path)
    }
    private val attempts = mutableMapOf<String, Long>()
    private val running = mutableSetOf<String>()
    private fun now() = System.nanoTime() / 1000000

    fun update(peer: String, requests: JSONArray?, scope: CoroutineScope) {
        if (requests == null) return
        attempts.entries.removeAll { it.value < now() }
        for (index in 0 until minOf(requests.length(), 4)) {
            val id = requests.optString(index); val key = "$peer:$id"
            if (!idPattern.matches(id) || key in attempts || key in running || running.size >= 4 || attempts.size >= 128) continue
            running.add(key); attempts[key] = now() + 100000
            scope.launch {
                try { forward(peer, id) }
                catch (error: CancellationException) { throw error }
                catch (_: Exception) { attempts[key] = now() + 10000 }
                finally { running.remove(key) }
            }
        }
    }

    private suspend fun forward(peer: String, id: String) {
        val claim = call(peer, "claimNavigationRequest", JSONObject().put("requestId", id))
        check(claim.optBoolean("accepted")) { "Request already claimed" }
        val lease = claim.getString("lease")
        check(idPattern.matches(lease))
        var complete = false
        try {
            val path = claim.getString("path"); require(validPath(path)) { "Unsupported navigation request" }
            val authorization = claim.getString("authorization")
            require(authorization.length <= 16384 && Regex("Bearer [A-Za-z0-9_.-]+").matches(authorization)) { "Invalid navigation proof" }
            val response = fetch(path, authorization)
            val status = response.getInt("status"); require(status in 200..599)
            val packed = withContext(Dispatchers.Default) {
                val data = SessionCrypto.unb64(response.getString("body"))
                require(data.size <= MAX_BYTES) { "Navigation response is too large" }
                val output = ByteArrayOutputStream()
                GZIPOutputStream(output).use { it.write(data) }
                output.toByteArray().also { require(it.size <= MAX_BYTES) }
            }
            val digest = MessageDigest.getInstance("SHA-256").digest(packed).joinToString("") { "%02x".format(it) }
            for (offset in packed.indices step 3072) {
                val end = minOf(offset + 3072, packed.size)
                val reply = call(peer, "writeNavigationResponse", JSONObject().put("requestId", id).put("lease", lease)
                    .put("status", status).put("total", packed.size).put("digest", digest).put("offset", offset)
                    .put("chunk", Base64.getEncoder().encodeToString(packed.copyOfRange(offset, end))))
                check(reply.getInt("nextOffset") == end && reply.getBoolean("done") == (end == packed.size)) { "Invalid navigation transfer" }
            }
            complete = true
        } finally {
            if (!complete) runCatching { call(peer, "releaseNavigationRequest", JSONObject().put("requestId", id).put("lease", lease)) }
        }
    }
}
