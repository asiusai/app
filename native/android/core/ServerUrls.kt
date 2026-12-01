package ai.asius.app.core

import java.net.URI
import org.json.JSONObject

/** The API origin serves the relay, registration and navigation. Its relay uses the same host over WebSocket. */
data class ServerUrls(val api: String = "https://api.asius.ai", val storage: String = "https://storage.asius.ai") {
    val relay: String get() = if (api.isEmpty()) "" else "wss://" + api.removePrefix("https://")
    fun json() = JSONObject().put("api", api).put("storage", storage)
    companion object {
        fun parse(value: JSONObject?): ServerUrls {
            // Selections saved before the API URL existed use the defaults. App identity stays unchanged.
            if (value == null || !value.has("api")) return ServerUrls()
            return ServerUrls(normalize(value.getString("api"), "https"), normalize(value.getString("storage"), "https"))
        }
        fun normalize(value: String, scheme: String = "https"): String {
            val text = value.trim()
            if (text.isEmpty()) return ""
            require(text.none { it.isWhitespace() || it in "\\?#" }) { "Invalid server URL" }
            val url = URI(text)
            require(url.scheme.equals(scheme, ignoreCase = true) && !url.host.isNullOrEmpty() && url.rawUserInfo == null &&
                url.rawPath in listOf("", "/") && url.port in -1..65535) { "Invalid server URL" }
            return URI(scheme, null, url.host.lowercase(), if (url.port == 443) -1 else url.port, null, null, null).toASCIIString()
        }
    }
}
