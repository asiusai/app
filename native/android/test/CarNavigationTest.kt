package ai.asius.app.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CarNavigationTest {
    private val now = 1800000000000L
    private fun event() = JSONObject().put("receivedAt", now).put("payload", JSONObject()
        .put("params", JSONObject().put("NavDestination", JSONObject().put("latitude", 58.38).put("longitude", 26.72)).put("IsMetric", true))
        .put("services", JSONObject().put("deviceState", JSONObject().put("started", true))
            .put("gpsLocation", JSONObject().put("hasFix", true).put("latitude", 58.37).put("longitude", 26.71).put("unixTimestampMillis", now).put("speed", 12.0).put("bearingDeg", 90))
            .put("navInstruction", JSONObject().put("maneuverPrimaryText", "Turu").put("maneuverDistance", 150).put("distanceRemaining", 1200).put("timeRemaining", 180))))
    @Test fun freshGuidanceUsesDeviceFixAndUnits() {
        val event = event()
        val state = CarNavigationState.from(event, now)
        assertTrue(state.fresh); assertTrue(state.started); assertEquals(90.0, state.position!!.heading!!, 0.01)
        assertEquals("Turu", state.instruction!!.getString("maneuverPrimaryText"))
        event.getJSONObject("payload").getJSONObject("params").put("IsMetric", "0")
        assertFalse(CarNavigationState.from(event, now).metric)
    }
    @Test fun parkedOrStaleStateNeverShowsDeviceTurnInstructions() {
        val event = event()
        assertNull(CarNavigationState.from(event, now + 5000).instruction)
        assertNull(CarNavigationState.from(event, now + 5000).position)
        event.getJSONObject("payload").getJSONObject("services").getJSONObject("deviceState").put("started", false)
        val parked = CarNavigationState.from(event, now)
        assertNull(parked.instruction); assertNotNull(parked.destination)
    }
    @Test fun oldFixesAndInvalidCoordinatesAreRejected() {
        val event = event()
        val services = event.getJSONObject("payload").getJSONObject("services")
        services.getJSONObject("gpsLocation").put("unixTimestampMillis", now - 11000)
        assertNull(CarNavigationState.from(event, now).position)
        assertNull(NavPoint.parse(JSONObject().put("latitude", 200).put("longitude", 0)))
        assertNull(NavPoint.parse(JSONObject()))
        services.getJSONObject("navInstruction").put("timeRemaining", -1)
        assertNull(CarNavigationState.from(event, now).instruction)
    }
    @Test fun parkedPreviewKeepsDeviceOriginSeparateFromLiveGps() {
        val event = event()
        val payload = event.getJSONObject("payload")
        payload.getJSONObject("services").getJSONObject("deviceState").put("started", false)
        payload.getJSONObject("services").getJSONObject("gpsLocation").put("hasFix", false)
        val origin = JSONObject().put("latitude", 58.3).put("longitude", 26.7)
        payload.put("navigation", JSONObject().put("origin", origin).put("lastKnown", true))
        val parked = CarNavigationState.from(event, now)
        assertNull(parked.position); assertNull(parked.instruction)
        assertEquals(NavPoint(58.3, 26.7), parked.lastKnownPosition)
        assertNotNull(parked.destination)
        assertNull(CarNavigationState.from(event, now + 5000).lastKnownPosition)
        origin.put("latitude", 200)
        assertNull(CarNavigationState.from(event, now).lastKnownPosition)
        assertNull(CarNavigationState.from(null, now).lastKnownPosition)
    }
}
