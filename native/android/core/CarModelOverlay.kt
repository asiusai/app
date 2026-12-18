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
    private fun project(point: DoubleArray, viewFromCalib: Array<DoubleArray>, camera: Camera, width: Double, height: Double): Pair<Double, Double>? {
        val view = multiply(viewFromCalib, point)
        if (view[2] <= 0.001) return null
        val radial = hypot(view[0], view[1])
        val scale = if (camera.equidistant && radial > 1e-9) atan2(radial, view[2]) / radial else 1 / view[2]
        return Pair((camera.focal * view[0] * scale + camera.width / 2) * (width / camera.width), (camera.focal * view[1] * scale + camera.height / 2) * (height / camera.height))
    }
    private fun viewFromCalib(calibration: Calibration, wide: Boolean): Array<DoubleArray> {
        val deviceFromCalib = rotation(calibration.rpyCalib)
        return if (wide) multiply(multiply(VIEW_FROM_DEVICE, rotation(calibration.wideFromDeviceEuler)), deviceFromCalib) else multiply(VIEW_FROM_DEVICE, deviceFromCalib)
    }
    fun pathDistance(path: Path) = min(100.0, max(10.0, path.x.lastOrNull() ?: 10.0))
    fun pathIndex(path: Path, distance: Double): Int { var result = 0; path.x.forEachIndexed { index, x -> if (x <= distance) result = index }; return result }
    private fun interpolate(path: Path, index: Int, distance: Double): DoubleArray? {
        if (index <= 0 || index >= path.x.size - 1) return null
        val x0 = path.x[index]; val x1 = path.x.getOrElse(index + 1) { x0 }
        if (x1 == x0) return null
        val t = (distance - x0) / (x1 - x0)
        return doubleArrayOf(distance, path.y[index] + t * (path.y.getOrElse(index + 1) { 0.0 } - path.y[index]), path.z[index] + t * (path.z.getOrElse(index + 1) { 0.0 } - path.z[index]))
    }

    fun projectPolygon(path: Path, calibration: Calibration, wide: Boolean, width: Double, height: Double, yOffset: Double, zOffset: Double, maxIndex: Int,
                       maxDistance: Double? = null, allowInvert: Boolean = true, minDistance: Double = 0.0): List<Pair<Double, Double>> {
        val view = viewFromCalib(calibration, wide)
        val camera = camera(calibration.sensor, wide, calibration.deviceType)
        val source = mutableListOf<DoubleArray>()
        val minIndex = pathIndex(path, minDistance)
        val start = if (minDistance > 0) interpolate(path, minIndex, minDistance) else null
        if (start != null) source.add(start)
        for (index in (if (start != null) minIndex + 1 else 0)..min(maxIndex, path.x.size - 1)) {
            val x = path.x[index]
            if (x >= minDistance) source.add(doubleArrayOf(x, path.y.getOrElse(index) { 0.0 }, path.z.getOrElse(index) { 0.0 }))
        }
        if (maxDistance != null) interpolate(path, maxIndex, maxDistance)?.let { source.add(it) }
        val left = mutableListOf<Pair<Double, Double>>(); val right = mutableListOf<Pair<Double, Double>>()
        for (point in source) {
            val l = project(doubleArrayOf(point[0], point[1] - yOffset, point[2] + zOffset), view, camera, width, height) ?: continue
            val r = project(doubleArrayOf(point[0], point[1] + yOffset, point[2] + zOffset), view, camera, width, height) ?: continue
            val inClip = listOf(l.first, r.first).all { it >= -500 && it <= width + 500 } && listOf(l.second, r.second).all { it >= -500 && it <= height + 500 }
            if (inClip) { left.add(l); right.add(r) }
        }
        if (!allowInvert && left.size > 1) {
            var minimum = Double.POSITIVE_INFINITY
            val keep = left.map { (_, y) -> minimum = min(minimum, y); y == minimum }
            return left.filterIndexed { index, _ -> keep[index] } + right.filterIndexed { index, _ -> keep[index] }.reversed()
        }
        return left + right.reversed()
    }

    private fun rgba(r: Int, g: Int, b: Int, alpha: Double) = ((alpha.coerceIn(0.0, 1.0) * 255).roundToInt() shl 24) or (r shl 16) or (g shl 8) or b

    /** Lane lines and road edges green next to the car, white beyond or while overriding; the path only while engaged. */
    fun overlay(model: Model, calibration: Calibration, wide: Boolean, width: Double, height: Double, overriding: Boolean, showPath: Boolean): Overlay {
        val maxDistance = pathDistance(model.position)
        val laneMaxIndex = pathIndex(model.laneLines.firstOrNull() ?: model.position, maxDistance)
        val lines = model.laneLines.mapIndexed { index, line ->
            val probability = model.laneLineProbs.getOrElse(index) { 0.0 }
            val adjacent = index == 1 || index == 2
            Polygon(projectPolygon(line, calibration, wide, width, height, (if (index == 0) 0.12 else 0.16) * probability, 0.0, laneMaxIndex),
                if (adjacent && !overriding) rgba(0, 255, 64, min(probability, 0.7)) else rgba(255, 255, 255, min(probability, 0.7)))
        } + model.roadEdges.mapIndexed { index, edge ->
            val probability = max(1 - model.roadEdgeStds.getOrElse(index) { 1.0 }, 0.0)
            val adjacent = model.laneLineProbs.getOrElse(index + 1) { 0.0 } < 0.25
            Polygon(projectPolygon(edge, calibration, wide, width, height, 0.16, 0.0, laneMaxIndex),
                if (adjacent && !overriding) rgba(0, 255, 64, min(probability, 0.7)) else rgba(255, 255, 255, min(probability, 0.7)))
        }
        val path = if (showPath) projectPolygon(model.position, calibration, wide, width, height, 0.9, calibration.height ?: 1.22,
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
