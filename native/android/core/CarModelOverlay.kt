package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.*

/** openpilot's lane lines, road edges, and path on the live video. A port of src/openpilot-overlay (projection.ts, model.ts). */
object CarModelOverlay {
    class Path(val x: DoubleArray, val y: DoubleArray, val z: DoubleArray)
    class Calibration(val rpyCalib: DoubleArray, val wideFromDeviceEuler: DoubleArray, val sensor: String, val deviceType: String?, val height: Double?)
    class Model(val position: Path, val laneLines: List<Path>, val laneLineProbs: DoubleArray, val roadEdges: List<Path>, val roadEdgeStds: DoubleArray)
    /** A filled polygon in image pixels, with its color as ARGB. */
    class Polygon(val points: List<Pair<Double, Double>>, val color: Int)
    class Overlay(val lines: List<Polygon>, val path: List<Pair<Double, Double>>)

    /** Path fill from the bottom, as ARGB: rgb(13 248 122) at 0.4, rgb(114 255 92) at 0.35 halfway, transparent at the top. */
    val PATH_GRADIENT = listOf(0f to 0x660df87a, 0.5f to 0x5972ff5c, 1f to 0x0072ff5c)

    private val VIEW_FROM_DEVICE: Array<DoubleArray> = arrayOf(doubleArrayOf(0.0, 1.0, 0.0), doubleArrayOf(0.0, 0.0, 1.0), doubleArrayOf(1.0, 0.0, 0.0))
    private fun multiply(a: Array<DoubleArray>, b: Array<DoubleArray>): Array<DoubleArray> = Array(3) { row -> DoubleArray(3) { column -> (0 until 3).sumOf { a[row][it] * b[it][column] } } }
    private fun multiply(m: Array<DoubleArray>, p: DoubleArray) = DoubleArray(3) { row -> m[row][0] * p[0] + m[row][1] * p[1] + m[row][2] * p[2] }
    private fun rotation(rpy: DoubleArray): Array<DoubleArray> {
        val (roll, pitch, yaw) = Triple(rpy.getOrElse(0) { 0.0 }, rpy.getOrElse(1) { 0.0 }, rpy.getOrElse(2) { 0.0 })
        val cr = cos(roll); val sr = sin(roll); val cp = cos(pitch); val sp = sin(pitch); val cy = cos(yaw); val sy = sin(yaw)
        return arrayOf(
            doubleArrayOf(cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr),
            doubleArrayOf(sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr),
            doubleArrayOf(-sp, cp * sr, cp * cr),
        )
    }
    private class Camera(val width: Double, val height: Double, val focal: Double, val equidistant: Boolean)
    private fun camera(sensor: String, wide: Boolean, deviceType: String?): Camera {
        val os04c10 = sensor == "os04c10"
        // The Asius v0 wide camera has a 1.7 mm equidistant fisheye lens (r = f * theta); other cameras use a pinhole model.
        return if (wide) Camera(if (os04c10) 1344.0 else 1928.0, if (os04c10) 760.0 else 1208.0, if (os04c10) 425.25 else 567.0, os04c10 && deviceType == "v0")
        else Camera(if (os04c10) 1344.0 else 1928.0, if (os04c10) 760.0 else 1208.0, if (os04c10) (if (deviceType == "v0") 1083.0 else 1141.5) else 2648.0, false)
    }
    private fun project(px: Double, py: Double, pz: Double, viewFromCalib: Array<DoubleArray>, camera: Camera, width: Double, height: Double): Pair<Double, Double>? {
        val r0 = viewFromCalib[0]; val r1 = viewFromCalib[1]; val r2 = viewFromCalib[2]
        val vx = r0[0] * px + r0[1] * py + r0[2] * pz
        val vy = r1[0] * px + r1[1] * py + r1[2] * pz
        val vz = r2[0] * px + r2[1] * py + r2[2] * pz
        if (vz <= 0.001) return null
        val radial = hypot(vx, vy)
        val scale = if (camera.equidistant && radial > 1e-9) atan2(radial, vz) / radial else 1.0 / vz
        return Pair((camera.focal * vx * scale + camera.width / 2.0) * (width / camera.width), (camera.focal * vy * scale + camera.height / 2.0) * (height / camera.height))
    }
    private fun viewFromCalib(calibration: Calibration, wide: Boolean): Array<DoubleArray> {
        val deviceFromCalib = rotation(calibration.rpyCalib)
        return if (wide) multiply(multiply(VIEW_FROM_DEVICE, rotation(calibration.wideFromDeviceEuler)), deviceFromCalib) else multiply(VIEW_FROM_DEVICE, deviceFromCalib)
    }
    fun pathDistance(path: Path) = min(100.0, max(10.0, path.x.lastOrNull() ?: 10.0))
    fun pathIndex(path: Path, distance: Double): Int { var result = 0; path.x.forEachIndexed { index, x -> if (x <= distance) result = index }; return result }

    fun projectPolygon(path: Path, calibration: Calibration, wide: Boolean, width: Double, height: Double, yOffset: Double, zOffset: Double, maxIndex: Int,
                       maxDistance: Double? = null, allowInvert: Boolean = true, minDistance: Double = 0.0): List<Pair<Double, Double>> =
        projectPolygonPrepared(path, viewFromCalib(calibration, wide), camera(calibration.sensor, wide, calibration.deviceType),
            width, height, yOffset, zOffset, maxIndex, maxDistance, allowInvert, minDistance)

    private fun projectPolygonPrepared(path: Path, view: Array<DoubleArray>, camera: Camera, width: Double, height: Double, yOffset: Double, zOffset: Double,
                                       maxIndex: Int, maxDistance: Double? = null, allowInvert: Boolean = true, minDistance: Double = 0.0): List<Pair<Double, Double>> {
        val xs = path.x; val ys = path.y; val zs = path.z
        val cap = min(maxIndex, xs.size - 1) + 2
        val left = ArrayList<Pair<Double, Double>>(max(0, cap))
        val right = ArrayList<Pair<Double, Double>>(max(0, cap))
        val maxX = width + 500.0; val maxY = height + 500.0
        fun addPoint(px: Double, py: Double, pz: Double) {
            val l = project(px, py - yOffset, pz + zOffset, view, camera, width, height) ?: return
            val r = project(px, py + yOffset, pz + zOffset, view, camera, width, height) ?: return
            if (l.first >= -500.0 && l.first <= maxX && r.first >= -500.0 && r.first <= maxX &&
                l.second >= -500.0 && l.second <= maxY && r.second >= -500.0 && r.second <= maxY) {
                left.add(l); right.add(r)
            }
        }
        fun addInterpolated(index: Int, distance: Double): Boolean {
            if (index <= 0 || index >= xs.size - 1) return false
            val x0 = xs[index]; val x1 = if (index + 1 < xs.size) xs[index + 1] else x0
            if (x1 == x0) return false
            val t = (distance - x0) / (x1 - x0)
            val y0 = ys[index]; val y1 = if (index + 1 < ys.size) ys[index + 1] else 0.0
            val z0 = zs[index]; val z1 = if (index + 1 < zs.size) zs[index + 1] else 0.0
            addPoint(distance, y0 + t * (y1 - y0), z0 + t * (z1 - z0))
            return true
        }
        val minIndex = pathIndex(path, minDistance)
        val hasStart = minDistance > 0.0 && addInterpolated(minIndex, minDistance)
        val endIndex = min(maxIndex, xs.size - 1)
        for (index in (if (hasStart) minIndex + 1 else 0)..endIndex) {
            val x = xs[index]
            if (x >= minDistance) addPoint(x, if (index < ys.size) ys[index] else 0.0, if (index < zs.size) zs[index] else 0.0)
        }
        if (maxDistance != null) addInterpolated(maxIndex, maxDistance)
        if (!allowInvert && left.size > 1) {
            var minimum = Double.POSITIVE_INFINITY
            val keep = BooleanArray(left.size)
            var kept = 0
            for (i in left.indices) {
                val y = left[i].second
                if (y <= minimum) {
                    minimum = y
                    keep[i] = true
                    kept++
                }
            }
            val out = ArrayList<Pair<Double, Double>>(kept * 2)
            for (i in left.indices) if (keep[i]) out.add(left[i])
            for (i in right.lastIndex downTo 0) if (keep[i]) out.add(right[i])
            return out
        }
        val out = ArrayList<Pair<Double, Double>>(left.size + right.size)
        out.addAll(left)
        for (i in right.lastIndex downTo 0) out.add(right[i])
        return out
    }

    private fun rgba(r: Int, g: Int, b: Int, alpha: Double) = ((alpha.coerceIn(0.0, 1.0) * 255).roundToInt() shl 24) or (r shl 16) or (g shl 8) or b

    /** Lane lines and road edges green next to the car, white beyond or while overriding; the path only while engaged. */
    fun overlay(model: Model, calibration: Calibration, wide: Boolean, width: Double, height: Double, overriding: Boolean, showPath: Boolean): Overlay {
        val view = viewFromCalib(calibration, wide)
        val camera = camera(calibration.sensor, wide, calibration.deviceType)
        val maxDistance = pathDistance(model.position)
        val laneMaxIndex = pathIndex(model.laneLines.firstOrNull() ?: model.position, maxDistance)
        val lines = ArrayList<Polygon>(model.laneLines.size + model.roadEdges.size)
        for (index in model.laneLines.indices) {
            val line = model.laneLines[index]
            val probability = model.laneLineProbs.getOrElse(index) { 0.0 }
            val adjacent = index == 1 || index == 2
            lines.add(Polygon(projectPolygonPrepared(line, view, camera, width, height, (if (index == 0) 0.12 else 0.16) * probability, 0.0, laneMaxIndex),
                if (adjacent && !overriding) rgba(0, 255, 64, min(probability, 0.7)) else rgba(255, 255, 255, min(probability, 0.7))))
        }
        for (index in model.roadEdges.indices) {
            val edge = model.roadEdges[index]
            val probability = max(1 - model.roadEdgeStds.getOrElse(index) { 1.0 }, 0.0)
            val adjacent = model.laneLineProbs.getOrElse(index + 1) { 0.0 } < 0.25
            lines.add(Polygon(projectPolygonPrepared(edge, view, camera, width, height, 0.16, 0.0, laneMaxIndex),
                if (adjacent && !overriding) rgba(0, 255, 64, min(probability, 0.7)) else rgba(255, 255, 255, min(probability, 0.7))))
        }
        val path = if (showPath) projectPolygonPrepared(model.position, view, camera, width, height, 0.9, calibration.height ?: 1.22,
            pathIndex(model.position, maxDistance), null, false, 1.5) else emptyList()
        return Overlay(lines, path)
    }

    /** The overlay inputs from an inCarState reply, or null when the app would not draw it (driver camera, missing or uncalibrated data). */
    fun parse(state: JSONObject, wide: Boolean): Triple<Model, Calibration, Pair<Boolean, Boolean>>? {
        val services = state.optJSONObject("services") ?: return null
        fun numbers(array: JSONArray?) = if (array == null) DoubleArray(0) else DoubleArray(array.length()) { array.optDouble(it) }.takeIf { values -> values.all { it.isFinite() } } ?: DoubleArray(0)
        fun path(value: JSONObject?): Path? = value?.let { Path(numbers(it.optJSONArray("x")), numbers(it.optJSONArray("y")), numbers(it.optJSONArray("z"))) }
        fun paths(array: JSONArray?) = if (array == null) emptyList() else (0 until array.length()).mapNotNull { path(array.optJSONObject(it)) }
        val model = services.optJSONObject("modelV2") ?: return null
        val calibration = services.optJSONObject("extrinsicsCalibration") ?: return null
        val sensor = services.optJSONObject(if (wide) "wideRoadCameraState" else "narrowRoadCameraState")?.optString("sensor").orEmpty()
        val rpy = numbers(calibration.optJSONArray("rpyCalib")); val wideEuler = numbers(calibration.optJSONArray("wideFromDeviceEuler"))
        if (calibration.optString("calStatus") != "calibrated" || sensor.isEmpty() || rpy.size != 3 || (wide && wideEuler.size != 3)) return null
        val position = path(model.optJSONObject("position")) ?: return null
        val device = services.optJSONObject("deviceState")
        val driving = services.optJSONObject("selfdriveState")
        val engaged = device?.optBoolean("started") == true && driving?.optBoolean("enabled") == true
        val overriding = engaged && driving?.optString("state") == "overriding"
        return Triple(
            Model(position, paths(model.optJSONArray("laneLines")), numbers(model.optJSONArray("laneLineProbs")), paths(model.optJSONArray("roadEdges")), numbers(model.optJSONArray("roadEdgeStds"))),
            Calibration(rpy, wideEuler, sensor, device?.optString("deviceType")?.ifEmpty { null }, numbers(calibration.optJSONArray("height")).firstOrNull()),
            Pair(overriding, engaged),
        )
    }
}
