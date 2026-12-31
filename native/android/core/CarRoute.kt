package ai.asius.app.core

import org.json.JSONObject
import kotlin.math.*

/** The route as Home draws it: the driven part of the line and the road speed limit. Same rules as navigation-follow.ts and navigation-speed-limit.ts. */
class CarRoute(val points: List<NavPoint>, preview: JSONObject?) {
    private val renderLengths = DoubleArray(points.size)
    private val limits: List<JSONObject?>?
    private val steps: List<JSONObject>

    init {
        if (points.size >= 2) {
            var prevY = mercatorY(points[0].latitude)
            for (index in 1 until points.size) {
                val a = points[index - 1]; val b = points[index]
                val nextY = mercatorY(b.latitude)
                renderLengths[index] = renderLengths[index - 1] + hypot(b.longitude - a.longitude, nextY - prevY)
                prevY = nextY
            }
        }
        val legs = preview?.optJSONArray("legs")
        val values = legs?.let { (0 until it.length()).flatMap { leg ->
            val array = it.optJSONObject(leg)?.optJSONObject("annotation")?.optJSONArray("maxspeed")
            if (array == null) emptyList() else (0 until array.length()).map { item -> array.optJSONObject(item) }
        } }
        limits = values?.takeIf { it.size == points.size - 1 }
        steps = legs?.let { (0 until it.length()).flatMap { leg ->
            val array = it.optJSONObject(leg)?.optJSONArray("steps")
            if (array == null) emptyList() else (0 until array.length()).mapNotNull { item -> array.optJSONObject(item) }
        } }.orEmpty()
    }

    /**
     * The turn after the device's current one, from the route's steps, as the app's "Then". The device's guidance decides:
     * a step counts only where its remaining distance and maneuver match the instruction, so a reroute never shows old turns.
     */
    fun nextStep(instruction: JSONObject): JSONObject? {
        val target = instruction.optDouble("distanceRemaining") - instruction.optDouble("maneuverDistance")
        if (!target.isFinite()) return null
        val type = instruction.optString("maneuverType"); val modifier = instruction.optString("maneuverModifier")
        var remaining = 0.0
        for (index in steps.indices.reversed()) {
            remaining += steps[index].optDouble("distance", 0.0)
            // A roundabout banner can have a different type from its exit maneuver.
            val banners = steps.getOrNull(index - 1)?.optJSONArray("bannerInstructions")
            val maneuvers = listOfNotNull(steps[index].optJSONObject("maneuver")) +
                (0 until (banners?.length() ?: 0)).mapNotNull { banners!!.optJSONObject(it)?.optJSONObject("primary") }
            if (abs(remaining - target) < 25 && maneuvers.any { it.optString("type") == type && it.optString("modifier") == modifier }) {
                val next = steps.getOrNull(index + 1)?.optJSONObject("maneuver") ?: return null
                return JSONObject().put("maneuverPrimaryText", next.optString("instruction")).put("maneuverType", next.optString("type"))
                    .put("maneuverModifier", next.optString("modifier"))
            }
        }
        return null
    }

    private inline fun segments(position: NavPoint, visit: (index: Int, t: Double, distSq: Double) -> Unit) {
        val scaleX = 111320 * cos(Math.toRadians(position.latitude))
        for (index in 0 until points.size - 1) {
            val a = points[index]; val b = points[index + 1]
            val x = (a.longitude - position.longitude) * scaleX; val y = (a.latitude - position.latitude) * 111320
            val dx = (b.longitude - a.longitude) * scaleX; val dy = (b.latitude - a.latitude) * 111320
            val length = dx * dx + dy * dy
            if (length < 0.01) continue
            val t = (-(x * dx + y * dy) / length).coerceIn(0.0, 1.0)
            val ex = x + t * dx; val ey = y + t * dy
            visit(index, t, ex * ex + ey * ey)
        }
    }

    /** Line fraction behind the position, for line-trim-offset. 0 when the position is 60 m or more from the route. */
    fun progress(position: NavPoint): Double {
        if (points.size < 2 || renderLengths.last() <= 0) return 0.0
        var bestIndex = -1
        var bestFraction = 0.0
        var bestDistSq = 3600.0
        segments(position) { index, t, distSq ->
            if (distSq < bestDistSq) { bestIndex = index; bestFraction = t; bestDistSq = distSq }
        }
        if (bestIndex < 0) return 0.0
        val start = renderLengths[bestIndex]
        return ((start + (renderLengths[bestIndex + 1] - start) * bestFraction) / renderLengths.last()).coerceIn(0.0, 1.0)
    }

    /** Road speed limit from the route's maxspeed annotations. Null off the route, without data, or when nearby segments disagree. */
    fun speedLimit(position: NavPoint, metric: Boolean): Int? {
        val limits = limits ?: return null
        var candidates: MutableList<Pair<Double, Int?>>? = null
        val heading = position.heading
        segments(position) { index, _, distSq ->
            if (distSq <= 400.0) {
                val turned = heading != null && abs((bearing(points[index], points[index + 1]) - heading + 540) % 360 - 180) > 60
                if (!turned) {
                    val limit = limits[index]
                    val speed = if (limit == null || limit.optBoolean("unknown") || limit.optBoolean("none") || limit.optString("unit").isEmpty()) null
                        else limit.optDouble("speed").takeIf { it.isFinite() && it > 0 }
                    val kph = speed?.let { it * if (limit?.optString("unit") == "mph") 1.609344 else 1.0 }
                    val list = candidates ?: mutableListOf<Pair<Double, Int?>>().also { candidates = it }
                    list.add(sqrt(distSq) to kph?.let { (it / if (metric) 1.0 else 1.609344).roundToInt() })
                }
            }
        }
        val found = candidates ?: return null
        val closest = found.minByOrNull { it.first } ?: return null
        if (found.any { it.first < closest.first + 5 && it.second != closest.second }) return null
        return closest.second
    }

    companion object {
        private fun mercatorY(latitude: Double) = Math.toDegrees(ln(tan(PI / 4 + Math.toRadians(latitude) / 2)))
        fun bearing(a: NavPoint, b: NavPoint): Double {
            val delta = Math.toRadians(b.longitude - a.longitude)
            val y = sin(delta) * cos(Math.toRadians(b.latitude))
            val x = cos(Math.toRadians(a.latitude)) * sin(Math.toRadians(b.latitude)) - sin(Math.toRadians(a.latitude)) * cos(Math.toRadians(b.latitude)) * cos(delta)
            return (Math.toDegrees(atan2(y, x)) + 360) % 360
        }
    }
}
