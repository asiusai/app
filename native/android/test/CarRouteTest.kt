package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CarRouteTest {
    // Three points north along one street, about 111 m apart.
    private val points = listOf(NavPoint(59.430, 24.75), NavPoint(59.431, 24.75), NavPoint(59.432, 24.75))
    private fun preview(vararg limits: JSONObject) = JSONObject().put("legs", JSONArray().put(JSONObject().put("annotation", JSONObject().put("maxspeed", JSONArray(limits.toList())))))
    private fun limit(speed: Int, unit: String = "km/h") = JSONObject().put("speed", speed).put("unit", unit)

    @Test fun progressTrimsTheDrivenPartOnlyNearTheRoute() {
        val route = CarRoute(points, null)
        assertEquals(0.0, route.progress(points[0]), 1e-9)
        assertEquals(0.5, route.progress(points[1]), 1e-4)
        assertEquals(0.25, route.progress(NavPoint(59.4305, 24.75)), 1e-3)
        assertEquals(1.0, route.progress(points[2]), 1e-9)
        assertEquals(0.0, route.progress(NavPoint(59.431, 24.752)), 1e-9)
    }
    @Test fun speedLimitComesFromTheNearestSegmentInTheDrivingDirection() {
        val route = CarRoute(points, preview(limit(50), limit(70)))
        assertEquals(50, route.speedLimit(NavPoint(59.4303, 24.75, 0.0), true))
        assertEquals(70, route.speedLimit(NavPoint(59.4317, 24.75, 0.0), true))
        assertEquals(31, route.speedLimit(NavPoint(59.4303, 24.75), false))
        // Opposite direction, off the route, or at the joint of two different limits: no sign.
        assertNull(route.speedLimit(NavPoint(59.4303, 24.75, 180.0), true))
        assertNull(route.speedLimit(NavPoint(59.4303, 24.7510), true))
        assertNull(route.speedLimit(points[1], true))
    }
    @Test fun missingOrUnknownLimitsShowNoSign() {
        val position = NavPoint(59.4303, 24.75)
        assertNull(CarRoute(points, null).speedLimit(position, true))
        assertNull(CarRoute(points, preview(limit(50))).speedLimit(position, true))
        assertNull(CarRoute(points, preview(JSONObject().put("unknown", true), limit(70))).speedLimit(position, true))
        assertEquals(48, CarRoute(points, preview(limit(30, "mph"), limit(30, "mph"))).speedLimit(position, true))
    }
    @Test fun nextStepFollowsTheDeviceInstructionOnTheSameRoute() {
        fun step(type: String, modifier: String, instruction: String, distance: Double) = JSONObject().put("distance", distance)
            .put("maneuver", JSONObject().put("type", type).put("modifier", modifier).put("instruction", instruction))
        val preview = JSONObject().put("legs", JSONArray().put(JSONObject().put("steps", JSONArray()
            .put(step("depart", "", "Drive north", 59.0))
            .put(step("turn", "right", "Turn right onto Tatari", 1500.0))
            .put(step("turn", "left", "Turn left onto Liivalaia", 2781.98))
            .put(step("arrive", "", "You have arrived", 0.0)))))
        val route = CarRoute(points, preview)
        val instruction = JSONObject().put("maneuverType", "turn").put("maneuverModifier", "right").put("maneuverDistance", 59.0).put("distanceRemaining", 4340.98)
        val next = route.nextStep(instruction)!!
        assertEquals("Turn left onto Liivalaia", next.getString("maneuverPrimaryText"))
        assertEquals("left", next.getString("maneuverModifier"))
        // A different maneuver or remaining distance means a reroute: no old turns.
        assertNull(route.nextStep(JSONObject(instruction.toString()).put("maneuverModifier", "left")))
        assertNull(route.nextStep(JSONObject(instruction.toString()).put("distanceRemaining", 3000.0)))
        assertNull(CarRoute(points, null).nextStep(instruction))
    }
}
