package ai.asius.app.car

import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException

/** Public map access for the virtual device, with no device identity or authorization. */
class CarDemoMap(private val token: String) {
    private val http = OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()
    suspend fun request(path: String, params: Map<String, String>): JSONObject {
        check(token.isNotBlank()) { "Demo maps are unavailable in this build" }
        val url = ("https://api.mapbox.com/" + path).toHttpUrl().newBuilder().addQueryParameter("access_token", token)
        params.forEach { (key, value) -> url.addQueryParameter(key, value) }
        return suspendCancellableCoroutine { continuation ->
            val call = http.newCall(Request.Builder().url(url.build()).build())
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { if (continuation.isActive) continuation.resumeWithException(IOException("Cannot reach demo maps. Check internet access.")) }
                override fun onResponse(call: Call, response: Response) {
                    val result = runCatching {
                        response.use {
                            check(it.isSuccessful) { "Demo map request failed (${it.code})" }
                            val body = it.body ?: error("Empty map response")
                            val bytes = java.io.ByteArrayOutputStream()
                            body.byteStream().use { input ->
                                val buffer = ByteArray(8192)
                                while (true) {
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    check(bytes.size() + count <= 8388608) { "Demo route is too large" }
                                    bytes.write(buffer, 0, count)
                                }
                            }
                            JSONObject(bytes.toString("UTF-8"))
                        }
                    }
                    if (continuation.isActive) continuation.resumeWith(result)
                }
            })
        }
    }
}
