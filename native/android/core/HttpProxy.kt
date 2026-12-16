package ai.asius.app.core

import kotlinx.coroutines.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

/** Handles device HTTPS proxy jobs without a WebView. Access on Main. */
class HttpProxy(
    private val call: suspend (String, String, JSONObject) -> JSONObject,
    private val fetch: suspend (String, String, Map<String, String>, ByteArray?) -> Pair<Int, ByteArray> = Companion::defaultFetch,
) {
    companion object {
        const val MAX_BYTES = 8 * 1024 * 1024
        private val idPattern = Regex("[a-f0-9]{32}")
        private val allowedMethods = setOf("GET", "POST", "PUT", "DELETE")
        private val defaultClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .callTimeout(20, TimeUnit.SECONDS)
            .build()

        fun validUrl(url: String): Boolean = url.length <= 4096 && url.toHttpUrlOrNull()?.scheme == "https"

        suspend fun defaultFetch(method: String, url: String, headers: Map<String, String>, body: ByteArray?): Pair<Int, ByteArray> =
            withContext(Dispatchers.IO) {
                val parsed = url.toHttpUrl()
                require(parsed.scheme == "https") { "Unsupported proxy URL" }
                val builder = Request.Builder().url(parsed)
                var contentType: String? = null
                for ((name, value) in headers) {
                    builder.header(name, value)
                    if (name.equals("content-type", ignoreCase = true)) contentType = value
                }
                val requestBody = when {
                    body != null -> body.toRequestBody(contentType?.toMediaTypeOrNull())
                    method == "POST" || method == "PUT" -> ByteArray(0).toRequestBody(contentType?.toMediaTypeOrNull())
                    else -> null
                }
                builder.method(method, requestBody)
                defaultClient.newCall(builder.build()).execute().use { response ->
                    require(response.code !in 300..399) { "Proxy redirects are not allowed" }
                    val input = response.body
                    if (input == null) return@withContext Pair(response.code, ByteArray(0))
                    require(input.contentLength() <= MAX_BYTES) { "Proxy response is too large" }
                    val bytes = input.byteStream().use { stream ->
                        val output = ByteArrayOutputStream()
                        val chunk = ByteArray(16384)
                        while (true) {
                            val count = stream.read(chunk)
                            if (count < 0) break
                            require(output.size() + count <= MAX_BYTES) { "Proxy response is too large" }
                            output.write(chunk, 0, count)
                        }
                        output.toByteArray()
                    }
                    Pair(response.code, bytes)
                }
            }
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
        val claim = call(peer, "claimHttpRequest", JSONObject().put("requestId", id))
        check(claim.optBoolean("accepted")) { "Request already claimed" }
        val lease = claim.getString("lease")
        check(idPattern.matches(lease))
        var complete = false
        try {
            val method = claim.getString("method")
            require(method in allowedMethods) { "Unsupported proxy method" }
            val url = claim.getString("url")
            require(validUrl(url)) { "Unsupported proxy URL" }
            val headersObj = claim.optJSONObject("headers")
            val headers = mutableMapOf<String, String>()
            if (headersObj != null) {
                val keys = headersObj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    headers[key] = headersObj.getString(key)
                }
            }
            val body = if (claim.has("body") && !claim.isNull("body")) Base64.getDecoder().decode(claim.getString("body")) else null
            val (status, data) = fetch(method, url, headers, body)
            require(status in 200..599)
            val packed = withContext(Dispatchers.Default) {
                require(data.size <= MAX_BYTES) { "Proxy response is too large" }
                val output = ByteArrayOutputStream()
                GZIPOutputStream(output).use { it.write(data) }
                output.toByteArray().also { require(it.size <= MAX_BYTES) }
            }
            val digest = MessageDigest.getInstance("SHA-256").digest(packed).joinToString("") { "%02x".format(it) }
            for (offset in packed.indices step 3072) {
                val end = minOf(offset + 3072, packed.size)
                val reply = call(
                    peer,
                    "sendHttpResponse",
                    JSONObject().put("requestId", id).put("lease", lease)
                        .put("status", status).put("total", packed.size).put("digest", digest).put("offset", offset)
                        .put("chunk", Base64.getEncoder().encodeToString(packed.copyOfRange(offset, end))),
                )
                check(reply.getInt("nextOffset") == end && reply.getBoolean("done") == (end == packed.size)) { "Invalid proxy transfer" }
            }
            complete = true
        } finally {
            if (!complete) runCatching {
                call(peer, "sendHttpResponse", JSONObject().put("requestId", id).put("lease", lease).put("cancel", true))
            }
        }
    }
}
