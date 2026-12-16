package ai.asius.app.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** Only these services can receive native identity proofs. Redirects never forward them. */
class AuthenticatedHttp(private val identity: SessionCrypto, private val storageOrigin: String = "https://storage.asius.ai",
                        client: OkHttpClient = OkHttpClient(), private val apiOrigin: String = "https://api.asius.ai") {
    private val http = client.newBuilder().followRedirects(false).followSslRedirects(false).callTimeout(15, TimeUnit.SECONDS).build()
    suspend fun request(service: String, path: String, method: String, body: String?, navigationAuthorization: String? = null, requestedStorageOrigin: String? = null): JSONObject = withContext(Dispatchers.IO) {
        require(path.startsWith("/") && !path.startsWith("//") && path.none { it.isWhitespace() || it == '\\' || it == '#' }) { "Invalid service path" }
        require((body?.toByteArray(Charsets.UTF_8)?.size ?: 0) <= 1048576) { "Request body is too large" }
        require(requestedStorageOrigin == null || service == "storage") { "Only storage accepts a device server" }
        require(service != "storage" || storageOrigin.isNotEmpty()) { "Storage is disabled. Use Bluetooth to access the device." }
        val origin = when (service) { "navigation" -> apiOrigin; "storage" -> requestedStorageOrigin?.let { ServerUrls.normalize(it) } ?: storageOrigin; else -> error("Unsupported service") }
        require(origin.isNotEmpty()) { if (service == "storage") "Storage is disabled. Use Bluetooth to access the device." else "Asius API is disabled. Use Bluetooth." }
        val url = (origin + path).toHttpUrl()
        require(url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "") == path) { "Noncanonical service path" }
        val allowed = when (service) {
            "navigation" -> method == "GET" && url.encodedPath.startsWith("/v1/nav/")
            else -> method in listOf("GET", "POST", "PUT", "DELETE") && url.encodedPath.startsWith("/v1/")
        }
        require(allowed) { "Unsupported authenticated operation" }
        val authorization = if (service == "storage") {
            val iat = System.currentTimeMillis() / 1000
            val proof = JSONObject()
                .put("scope", "asius-request-v1")
                .put("aud", origin)
                .put("identity", identity.publicKey)
                .put("signingKey", identity.signingPublicKey)
                .put("method", method)
                .put("path", path)
                .put("bodyHash", SessionCrypto.b64(MessageDigest.getInstance("SHA-256").digest((body ?: "").toByteArray(Charsets.UTF_8))))
                .put("iat", iat)
                .put("exp", iat + 60)
                .put("nonce", SessionCrypto.b64(SessionCrypto.random(16)))
            proof.put("signature", SessionCrypto.b64(identity.sign(SessionCrypto.canonical(proof).toByteArray(Charsets.UTF_8))))
            "Asius " + SessionCrypto.b64(SessionCrypto.canonical(proof).toByteArray(Charsets.UTF_8))
        } else {
            require(navigationAuthorization != null && navigationAuthorization.length <= 16384 && Regex("Asius [A-Za-z0-9_-]+").matches(navigationAuthorization)) { "Navigation requires a device-signed request" }
            navigationAuthorization
        }
        val request = Request.Builder().url(url).header("Authorization", authorization)
            .method(method, if (method == "GET") null else (body ?: "").toRequestBody("application/json".toMediaType())).build()
        http.newCall(request).execute().use { response ->
            val input = response.body ?: error("Empty HTTP response")
            require(input.contentLength() <= 12 * 1024 * 1024) { "Service response is too large" }
            val bytes = input.byteStream().use { stream ->
                val output = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(16384)
                while (true) {
                    val count = stream.read(chunk)
                    if (count < 0) break
                    require(output.size() + count <= 12 * 1024 * 1024) { "Service response is too large" }
                    output.write(chunk, 0, count)
                }
                output.toByteArray()
            }
            val headers = JSONObject()
            for (name in listOf("content-type", "cache-control", "etag", "retry-after", "x-request-id")) response.header(name)?.let { headers.put(name, it) }
            JSONObject().put("status", response.code).put("headers", headers).put("body", SessionCrypto.b64(bytes))
        }
    }
}
