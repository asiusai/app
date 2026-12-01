package ai.asius.app.core

import kotlin.math.*

/** Web Mercator camera with continuous, finger-anchored zoom. All distances use surface pixels. */
class CarMapViewport {
    var center: NavPoint? = null
    var zoom = 14.0; private set
    var bearing = 0.0
    fun world(point: NavPoint): Pair<Double, Double> {
        val size = 512 * 2.0.pow(zoom)
        val sine = sin(Math.toRadians(point.latitude.coerceIn(-85.0, 85.0)))
        return Pair((point.longitude + 180) / 360 * size, (0.5 - ln((1 + sine) / (1 - sine)) / (4 * PI)) * size)
    }
    private fun coordinate(x: Double, y: Double): NavPoint {
        val size = 512 * 2.0.pow(zoom)
        return NavPoint(Math.toDegrees(atan(sinh(PI * (1 - 2 * y / size)))).coerceIn(-85.0, 85.0), ((x / size * 360) % 360 + 360) % 360 - 180)
    }
    private fun unrotate(x: Double, y: Double): Pair<Double, Double> {
        val angle = Math.toRadians(-bearing)
        return Pair(x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle))
    }
    fun pan(distanceX: Double, distanceY: Double) {
        if (!distanceX.isFinite() || !distanceY.isFinite()) return
        val (cx, cy) = world(center ?: return)
        val (dx, dy) = unrotate(distanceX, distanceY)
        center = coordinate(cx + dx, cy + dy)
    }
    fun scale(focusX: Double, focusY: Double, factor: Double) {
        if (!factor.isFinite() || factor <= 0 || !focusX.isFinite() || !focusY.isFinite()) return
        val (cx, cy) = world(center ?: return)
        val (dx, dy) = unrotate(focusX, focusY)
        val next = (zoom + log2(factor)).coerceIn(3.0, 18.0)
        val ratio = 2.0.pow(next - zoom)
        zoom = next
        center = coordinate((cx + dx) * ratio - dx, (cy + dy) * ratio - dy)
    }
}
