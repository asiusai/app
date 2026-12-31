package ai.asius.app.core

import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/** Parses Android Auto navigation intents (`androidx.car.app.action.NAVIGATE` / `ACTION_VIEW` with `geo:` URIs). */
object CarNavigateIntent {
    const val ACTION_NAVIGATE = "androidx.car.app.action.NAVIGATE"
    const val ACTION_VIEW = "android.intent.action.VIEW"

    sealed interface Target {
        data class Coordinates(val point: NavPoint, val label: String) : Target
        data class Query(val query: String, val proximity: NavPoint? = null) : Target
    }

    private val COORD_LABEL = Regex("""^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*(?:\(([^)]*)\))?\s*$""")

    fun parse(action: String?, dataString: String?): Target? {
        if (action != ACTION_NAVIGATE && action != ACTION_VIEW) return null
        val raw = dataString?.trim().orEmpty()
        if (!raw.startsWith("geo:", ignoreCase = true)) return null
        val body = raw.substring(4)
        val qMark = body.indexOf('?')
        val coordPart = (if (qMark >= 0) body.substring(0, qMark) else body).removePrefix("//")
        val queryPart = if (qMark >= 0) body.substring(qMark + 1) else ""

        val baseCoords = parseCoords(decode(coordPart))
        val qParam = extractParam(queryPart, "q")?.trim().orEmpty()

        if (qParam.isNotEmpty()) {
            val qCoords = parseCoords(qParam)
            if (qCoords != null) {
                val (point, label) = qCoords
                if (!isOrigin(point)) return Target.Coordinates(point, label ?: formatCoords(point))
            }
            val proximity = baseCoords?.first?.takeUnless(::isOrigin)
            return Target.Query(qParam, proximity)
        }

        if (baseCoords != null) {
            val (point, label) = baseCoords
            if (!isOrigin(point)) return Target.Coordinates(point, label ?: formatCoords(point))
        }
        return null
    }

    private fun isOrigin(p: NavPoint) = p.latitude == 0.0 && p.longitude == 0.0

    private fun formatCoords(p: NavPoint) = String.format(java.util.Locale.US, "%.5f, %.5f", p.latitude, p.longitude)

    private fun parseCoords(text: String): Pair<NavPoint, String?>? {
        val m = COORD_LABEL.matchEntire(text) ?: return null
        val lat = m.groupValues[1].toDoubleOrNull() ?: return null
        val lng = m.groupValues[2].toDoubleOrNull() ?: return null
        if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return null
        val label = m.groupValues[3].trim().takeIf { it.isNotEmpty() }
        return NavPoint(lat, lng) to label
    }

    private fun extractParam(query: String, key: String): String? {
        if (query.isEmpty()) return null
        for (pair in query.split('&')) {
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) pair.substring(0, eq) else pair
            if (k == key) return if (eq >= 0) decode(pair.substring(eq + 1)) else ""
        }
        return null
    }

    private fun decode(value: String): String =
        runCatching { URLDecoder.decode(value, StandardCharsets.UTF_8.name()) }.getOrDefault(value)
}
