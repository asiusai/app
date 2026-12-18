package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject

/** One ICE server from the device's prepareLive answer. */
data class LiveIceServer(val urls: List<String>, val username: String?, val credential: String?)

/** Live video signaling shared by native views. Same rules as webrtc.ts and turn.ts in the web app. */
object LiveVideoSignal {
    /** The phone cannot resolve the device's mDNS names. Drop those candidates and hide the names. */
    fun stripMdnsCandidates(sdp: String): String = sdp.split(Regex("\r\n|\n"))
        .filter { line -> !line.startsWith("a=candidate:") || line.split(' ').getOrNull(4)?.endsWith(".local") != true }
        .joinToString("\r\n") { it.replace(Regex("[\\w-]+\\.local\\b"), "0.0.0.0") }

    /** ICE servers for an internet stream, or an error that explains why the device cannot stream. */
    fun iceServers(result: Any?, now: Long = System.currentTimeMillis()): List<LiveIceServer> {
        val value = result as? JSONObject ?: error("Invalid video setup response. Update the device and retry.")
        when (value.optString("mode")) {
            "unavailable" -> error(value.optString("error").ifBlank { "Live video is unavailable" })
            "internet" -> {}
            else -> error("Invalid video setup response. Update the device and retry.")
        }
        val expires = value.optDouble("expiresAt")
        check(expires.isFinite() && expires > now) { "Video credentials expired. Check the device clock and retry." }
        val servers = value.optJSONArray("iceServers") ?: JSONArray()
        val parsed = (0 until servers.length()).map { index ->
            val server = servers.getJSONObject(index)
            val urls = when (val raw = server.get("urls")) {
                is JSONArray -> (0 until raw.length()).map { raw.getString(it) }
                else -> listOf(raw.toString())
            }.filter { it.isNotBlank() }
            check(urls.isNotEmpty()) { "Invalid video setup response. Update the device and retry." }
            LiveIceServer(urls, server.optString("username").ifEmpty { null }, server.optString("credential").ifEmpty { null })
        }
        check(parsed.isNotEmpty()) { "Invalid video setup response. Update the device and retry." }
        return parsed
    }

    /** The startStream request for one in-car camera. */
    fun offer(sdp: String, camera: String): JSONObject = JSONObject().put("sdp", stripMdnsCandidates(sdp))
        .put("cameras", JSONArray().put(camera)).put("bridgeServicesOut", JSONArray()).put("inCar", true)

    fun answer(result: Any?): String {
        val value = result as? JSONObject
        check(value?.optString("type") == "answer" && value.optString("sdp").isNotBlank()) { "Invalid video answer from the device" }
        return value.getString("sdp")
    }

    fun cameraSwitch(camera: String): String = JSONObject().put("type", "livestreamCameraSwitch").put("data", JSONObject().put("camera", camera)).toString()
}
