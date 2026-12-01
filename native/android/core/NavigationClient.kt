package ai.asius.app.core

import org.json.JSONObject
import java.util.Locale

/** Reads search results and the selected route from the authorized device connection. */
class NavigationClient(private val session: DeviceSession) {
    suspend fun search(peer: String, query: String, searchSession: String, position: NavPoint?): List<JSONObject> {
        val params = JSONObject().put("query", query).put("session", searchSession).put("language", Locale.getDefault().language)
        if (position != null) params.put("latitude", position.latitude).put("longitude", position.longitude)
        val rows = (session.call(peer, "searchNavigation", params, 45000) as JSONObject).getJSONArray("suggestions")
        return (0 until rows.length()).map { rows.getJSONObject(it) }
    }
    suspend fun retrieve(peer: String, suggestion: JSONObject, searchSession: String): JSONObject {
        val point = NavPoint.parse(session.call(peer, "retrieveNavigationLocation", JSONObject().put("mapboxId", suggestion.getString("mapbox_id")).put("session", searchSession), 45000) as JSONObject) ?: error("Invalid destination")
        return JSONObject().put("latitude", point.latitude).put("longitude", point.longitude).put("name", suggestion.optString("name")).put("address", suggestion.optString("full_address", suggestion.optString("place_formatted")))
    }
    suspend fun route(peer: String, revision: String): JSONObject {
        require(revision.matches(Regex("[a-f0-9]{64}")))
        val output = java.io.ByteArrayOutputStream()
        var total = -1
        while (true) {
            val offset = output.size()
            val reply = session.call(peer, "getNavigationRoute", JSONObject().put("revision", revision).put("offset", offset), 15000) as JSONObject
            val bytes = java.util.Base64.getDecoder().decode(reply.getString("chunk"))
            if (total < 0) total = reply.getInt("total")
            check(total in 1..8388608 && reply.getInt("total") == total && bytes.size in 1..3072 && reply.getString("revision") == revision && reply.getInt("offset") == offset && reply.getInt("nextOffset") == offset + bytes.size && offset + bytes.size <= total) { "Invalid route transfer" }
            output.write(bytes)
            check(reply.getBoolean("done") == (output.size() == total))
            if (reply.getBoolean("done")) break
        }
        val packed = output.toByteArray()
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(packed).joinToString("") { "%02x".format(it) }
        check(hash == revision) { "Route integrity check failed" }
        val data = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPInputStream(packed.inputStream()).use { stream ->
            val buffer = ByteArray(8192)
            while (true) {
                val size = stream.read(buffer)
                if (size < 0) break
                check(data.size() + size <= 8388608) { "Route is too large" }
                data.write(buffer, 0, size)
            }
        }
        return JSONObject(data.toString("UTF-8"))
    }
    suspend fun navigate(peer: String, destination: JSONObject) {
        val point = NavPoint.parse(destination) ?: error("Invalid destination")
        val name = destination.getString("name").trim()
        val address = destination.getString("address").trim()
        check(name.length in 1..256 && address.length <= 1024) { "Invalid destination description" }
        val result = session.call(peer, "setNavDestination", point.json().put("name", name).put("address", address), 10000) as JSONObject
        check(result.optInt("success") == 1) { result.optString("error", "The device did not accept the destination") }
    }
    suspend fun stop(peer: String) {
        val result = session.call(peer, "clearNavDestination", null, 10000) as JSONObject
        check(result.optInt("success") == 1) { result.optString("error", "The device did not stop navigation") }
    }
}

data class NavPoint(val latitude: Double, val longitude: Double, val heading: Double? = null) {
    fun json() = JSONObject().put("latitude", latitude).put("longitude", longitude)
    companion object {
        fun parse(value: JSONObject?): NavPoint? {
            val lat = value?.optDouble("latitude") ?: return null
            val lon = value.optDouble("longitude")
            if (!lat.isFinite() || lat !in -85.0..85.0 || !lon.isFinite() || lon !in -180.0..180.0) return null
            val bearing = value.optDouble("bearingDeg")
            val heading = if (bearing.isFinite() && value.optDouble("speed", 0.0) >= 1.0 && value.optDouble("bearingAccuracyDeg", 0.0) <= 45) (bearing % 360 + 360) % 360 else null
            return NavPoint(lat, lon, heading)
        }
    }
}

data class CarNavigationState(val fresh: Boolean, val started: Boolean, val metric: Boolean, val position: NavPoint?, val lastKnownPosition: NavPoint?, val destination: NavPoint?, val instruction: JSONObject?) {
    companion object {
        fun from(event: JSONObject?, now: Long = System.currentTimeMillis()): CarNavigationState {
            val received = event?.optLong("receivedAt", 0) ?: 0
            val fresh = received > 0 && now - received in 0..4999
            val payload = event?.optJSONObject("payload")
            val services = payload?.optJSONObject("services")
            val params = payload?.optJSONObject("params")
            val started = fresh && services?.optJSONObject("deviceState")?.optBoolean("started") == true
            val destination = if (fresh) NavPoint.parse(params?.optJSONObject("NavDestination")) else null
            val gps = listOf("gpsLocation", "gpsLocationExternal").mapNotNull { services?.optJSONObject(it) }
                .filter { fresh && it.optBoolean("hasFix") && kotlin.math.abs(now - it.optLong("unixTimestampMillis")) < 10000 && NavPoint.parse(it) != null }
                .maxByOrNull { it.optLong("unixTimestampMillis") }
            val instruction = services?.optJSONObject("navInstruction")?.takeIf {
                started && destination != null && it.has("maneuverPrimaryText") && listOf("maneuverDistance", "distanceRemaining", "timeRemaining").all { field -> it.optDouble(field).isFinite() && it.optDouble(field) >= 0 }
            }
            val metricValue = params?.opt("IsMetric")
            val metric = metricValue == null || metricValue == true || metricValue.toString() == "1"
            val lastKnownPosition = if (fresh) NavPoint.parse(payload?.optJSONObject("navigation")?.optJSONObject("origin")) else null
            return CarNavigationState(fresh, started, metric, NavPoint.parse(gps), lastKnownPosition, destination, instruction)
        }
    }
}
