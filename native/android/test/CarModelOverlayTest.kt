package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import kotlin.math.atan2
import kotlin.math.hypot

/** The same numbers as src/openpilot-overlay/projection.test.ts. */
class CarModelOverlayTest {
    private val point = CarModelOverlay.Path(doubleArrayOf(10.0), doubleArrayOf(1.0), doubleArrayOf(1.22))
    private fun calibration(deviceType: String = "v0") = CarModelOverlay.Calibration(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 0.0, 0.0), "os04c10", deviceType, null)
    private fun project(wide: Boolean, width: Double, height: Double, deviceType: String = "v0") =
        CarModelOverlay.projectPolygon(point, calibration(deviceType), wide, width, height, 0.0, 0.0, 0).first()

    @Test fun roadOverlayUsesTheMeasuredLensCalibration() {
        val (x, y) = project(false, 1344.0, 760.0)
        assertEquals(780.3, x, 1e-5); assertEquals(512.126, y, 1e-5)
        val (halfX, halfY) = project(false, 672.0, 380.0)
        assertEquals(x / 2, halfX, 1e-5); assertEquals(y / 2, halfY, 1e-5)
    }
    @Test fun wideOverlayUsesTheEquidistantFisheyeModel() {
        val (x, y) = project(true, 1344.0, 760.0)
        val theta = atan2(hypot(1.0, 1.22), 10.0) / hypot(1.0, 1.22)
        assertEquals(672 + 425.25 * theta, x, 1e-5); assertEquals(380 + 425.25 * 1.22 * theta, y, 1e-5)
        assertEquals(714.525, project(true, 1344.0, 760.0, "tici").first, 1e-5)
    }
    @Test fun overlayNeedsCalibrationAndColorsTheAdjacentLines() {
        fun path(y: Double) = JSONObject().put("x", JSONArray(listOf(0.0, 10.0, 20.0, 40.0))).put("y", JSONArray(listOf(y, y, y, y))).put("z", JSONArray(listOf(1.2, 1.2, 1.2, 1.2)))
        val state = JSONObject().put("services", JSONObject()
            .put("deviceState", JSONObject().put("started", true).put("deviceType", "v0"))
            .put("selfdriveState", JSONObject().put("enabled", true).put("state", "enabled"))
            .put("narrowRoadCameraState", JSONObject().put("sensor", "os04c10")).put("wideRoadCameraState", JSONObject().put("sensor", "os04c10"))
            .put("extrinsicsCalibration", JSONObject().put("calStatus", "calibrated").put("rpyCalib", JSONArray(listOf(0, 0, 0))).put("wideFromDeviceEuler", JSONArray(listOf(0, 0, 0))))
            .put("modelV2", JSONObject().put("position", path(0.0)).put("laneLines", JSONArray(listOf(path(-5.4), path(-1.8), path(1.8), path(5.4))))
                .put("laneLineProbs", JSONArray(listOf(0.1, 0.9, 0.9, 0.1))).put("roadEdges", JSONArray(listOf(path(-7.0), path(7.0)))).put("roadEdgeStds", JSONArray(listOf(0.5, 0.5)))))
        val (model, calibration, flags) = CarModelOverlay.parse(state, wide = false)!!
        assertEquals(Pair(false, true), flags)
        val overlay = CarModelOverlay.overlay(model, calibration, false, 1344.0, 760.0, overriding = flags.first, showPath = flags.second)
        assertEquals(6, overlay.lines.size)
        assertTrue(overlay.path.size >= 3)
        // Lines next to the car are green (rgb 0 255 64, at most 0.7 opacity); the outer ones white.
        assertEquals(0x00ff40, overlay.lines[1].color and 0xffffff)
        assertEquals(0xffffff, overlay.lines[0].color and 0xffffff)
        assertEquals(178.5, (overlay.lines[1].color ushr 24).toDouble(), 1.0)
        assertNotNull(CarModelOverlay.parse(state, wide = true))
        // Not calibrated, or the wide camera without its rotation: no overlay.
        state.getJSONObject("services").getJSONObject("extrinsicsCalibration").put("calStatus", "uncalibrated")
        assertNull(CarModelOverlay.parse(state, wide = false))
        state.getJSONObject("services").getJSONObject("extrinsicsCalibration").put("calStatus", "calibrated").put("wideFromDeviceEuler", JSONArray())
        assertNull(CarModelOverlay.parse(state, wide = true))
    }
}
