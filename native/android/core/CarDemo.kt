package ai.asius.app.core

import org.json.JSONObject
import kotlin.math.*

/** Virtual device navigation. Search and directions use the public map service. */
class CarDemo(private val request: suspend (String, Map<String, String>) -> JSONObject) {
    // The app's demo device: the demo drive starts here, in Tartu (app/src/demo/recording.json).
    private var position = NavPoint(58.364145, 26.740504)
    private var destination: JSONObject? = null
    private var distances = emptyList<Double>()
    private var travelled = 0.0
    private var generation = 0
    private val recent = mutableListOf(
        NavPoint(58.3804, 26.7224).json().put("name", "Tartu Town Hall Square").put("address", "Raekoja plats, Tartu"),
        NavPoint(58.3726, 26.7071).json().put("name", "Tartu Railway Station").put("address", "Vaksali 6, Tartu"),
        NavPoint(58.3957, 26.7491).json().put("name", "Estonian National Museum").put("address", "Muuseumi tee 2, Tartu"),
    )
    var metric = true
    var personality = 1
    var preview: JSONObject? = null; private set
    var route = emptyList<NavPoint>(); private set
    val active get() = destination != null
    val destinationName get() = destination?.optString("name") ?: "Demo destination"

    fun defaultDestination(): JSONObject = JSONObject(recent.first().toString())

    suspend fun search(query: String, session: String, proximity: NavPoint? = null): List<JSONObject> {
        if (query.isBlank()) return recent.map { JSONObject(it.toString()) }
        require(query.trim().length in 3..256)
        val near = proximity ?: position
        val rows = request("search/searchbox/v1/suggest", mapOf("q" to query.trim(), "session_token" to session,
            "limit" to "6", "language" to "en", "proximity" to "${near.longitude},${near.latitude}")).getJSONArray("suggestions")
        return (0 until min(6, rows.length())).map { rows.getJSONObject(it) }
    }
    suspend fun retrieve(suggestion: JSONObject, session: String): JSONObject {
        if (NavPoint.parse(suggestion) != null) return suggestion
        val id = java.net.URLEncoder.encode(suggestion.getString("mapbox_id"), "UTF-8")
        val point = request("search/searchbox/v1/retrieve/$id", mapOf("session_token" to session))
            .getJSONArray("features").getJSONObject(0).getJSONObject("geometry").getJSONArray("coordinates")
        return JSONObject().put("latitude", point.getDouble(1)).put("longitude", point.getDouble(0))
            .put("name", suggestion.getString("name")).put("address", suggestion.optString("full_address", suggestion.optString("place_formatted")))
    }
    suspend fun navigate(value: JSONObject) {
        val target = NavPoint.parse(value) ?: error("Invalid demo destination")
        require(value.optString("name").trim().length in 1..256 && value.optString("address").length <= 1024) { "Invalid destination description" }
        val current = ++generation
        val params = mapOf("geometries" to "geojson", "overview" to "full", "steps" to "true", "banner_instructions" to "true", "annotations" to "maxspeed")
        val distanceMeters = hypot(target.latitude - position.latitude, (target.longitude - position.longitude) * cos(Math.toRadians((position.latitude + target.latitude) / 2))) * 111320
        val starts = buildList {
            if (distanceMeters <= 100_000) add(position)
            // For distant destinations (e.g., another continent during review), start a ~2 km simulated drive nearby.
            val dLat = 0.014
            val dLng = 0.014 / max(0.2, cos(Math.toRadians(target.latitude)))
            add(NavPoint((target.latitude - dLat).coerceIn(-89.9, 89.9), ((target.longitude - dLng + 540.0) % 360.0) - 180.0))
            add(NavPoint((target.latitude + dLat).coerceIn(-89.9, 89.9), ((target.longitude + dLng + 540.0) % 360.0) - 180.0))
            add(NavPoint((target.latitude + dLat).coerceIn(-89.9, 89.9), ((target.longitude - dLng + 540.0) % 360.0) - 180.0))
            add(NavPoint((target.latitude - dLat).coerceIn(-89.9, 89.9), ((target.longitude + dLng + 540.0) % 360.0) - 180.0))
        }
        var candidate: JSONObject? = null
        for (start in starts) {
            val result = request("directions/v5/mapbox/driving-traffic/${start.longitude},${start.latitude};${target.longitude},${target.latitude}", params)
            candidate = result.optJSONArray("routes")?.optJSONObject(0)
            if (candidate != null) break
        }
        candidate ?: error("No driving route found")
        val geometry = candidate.getJSONObject("geometry").getJSONArray("coordinates")
        require(geometry.length() in 2..200000) { "Invalid demo route" }
        val points = (0 until geometry.length()).map {
            val point = geometry.getJSONArray(it)
            NavPoint.parse(JSONObject().put("longitude", point.getDouble(0)).put("latitude", point.getDouble(1))) ?: error("Invalid route position")
        }
        require(candidate.getDouble("distance").let { it.isFinite() && it >= 0 } && candidate.getDouble("duration").let { it.isFinite() && it >= 0 })
        check(current == generation) { "Navigation request cancelled" }
        distances = points.zipWithNext { a, b -> hypot(b.latitude - a.latitude, (b.longitude - a.longitude) * cos(Math.toRadians((a.latitude + b.latitude) / 2))) * 111320 }.runningFold(0.0, Double::plus)
        route = points; travelled = 0.0; preview = candidate; destination = JSONObject(value.toString()); position = points.first()
        recent.removeAll { NavPoint.parse(it) == target }; recent.add(0, JSONObject(value.toString()))
        while (recent.size > 20) recent.removeAt(recent.lastIndex)
    }
    fun stop() { generation++; destination = null; preview = null; route = emptyList(); distances = emptyList(); travelled = 0.0 }
    fun advance(seconds: Double) {
        require(seconds.isFinite() && seconds >= 0)
        if (!active) return
        travelled = min(distances.last(), travelled + seconds * 12)
        val index = distances.indexOfFirst { it > travelled }.let { if (it < 0) route.lastIndex else max(1, it) }
        val a = route[index - 1]; val b = route[index]
        val fraction = ((travelled - distances[index - 1]) / max(0.01, distances[index] - distances[index - 1])).coerceIn(0.0, 1.0)
        val heading = (Math.toDegrees(atan2((b.longitude - a.longitude) * cos(Math.toRadians(a.latitude)), b.latitude - a.latitude)) + 360) % 360
        position = NavPoint(a.latitude + (b.latitude - a.latitude) * fraction, a.longitude + (b.longitude - a.longitude) * fraction, heading)
    }
    fun state(): CarNavigationState {
        val data = preview
        val instruction = data?.let {
            val progress = if (distances.last() > 0) travelled / distances.last() else 1.0
            val steps = mutableListOf<JSONObject>()
            val legs = data.optJSONArray("legs")
            for (leg in 0 until (legs?.length() ?: 0)) {
                val items = legs!!.getJSONObject(leg).optJSONArray("steps")
                for (step in 0 until (items?.length() ?: 0)) steps.add(items!!.getJSONObject(step))
            }
            var next = 0; var distance = 0.0
            while (next < steps.lastIndex) { distance += steps[next].optDouble("distance", 0.0); next++; if (distance > progress * data.getDouble("distance")) break }
            val maneuver = steps.getOrNull(next)?.optJSONObject("maneuver")
            val banner = steps.getOrNull(max(0, next - 1))?.optJSONArray("bannerInstructions")?.optJSONObject(0)?.optJSONObject("primary")
            JSONObject().put("maneuverPrimaryText", if (progress >= 1) "You have arrived" else banner?.optString("text") ?: maneuver?.optString("instruction") ?: "Continue to destination")
                .put("maneuverSecondaryText", "Demo - $destinationName")
                .put("maneuverType", if (progress >= 1) "arrive" else banner?.optString("type") ?: maneuver?.optString("type") ?: "continue")
                .put("maneuverModifier", banner?.optString("modifier") ?: maneuver?.optString("modifier") ?: "straight")
                .put("maneuverDistance", max(0.0, distance - progress * data.getDouble("distance")))
                .put("distanceRemaining", data.getDouble("distance") * (1 - progress)).put("timeRemaining", data.getDouble("duration") * (1 - progress))
        }
        return CarNavigationState(true, active, metric, position, null, NavPoint.parse(destination), instruction)
    }
    fun device(): CarDeviceState {
        val moving = active && travelled < distances.last()
        return CarDeviceState(true, "Demo - no device connected", if (moving) "Simulated driving" else "Simulated stop",
            "Demo software", "Simulated device status", emptyList(), metric,
            if (moving) (12 * if (metric) 3.6 else 2.236936).roundToInt() else 0, personality,
            engaged = moving, driver = if (moving) CarDriverState(true, 0, 0.0) else null)
    }
}
