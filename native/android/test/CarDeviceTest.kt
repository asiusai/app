package ai.asius.app.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CarDeviceTest {
    private fun event(value: Any = true) = JSONObject().put("receivedAt", System.currentTimeMillis()).put("payload", JSONObject()
        .put("params", JSONObject().put("IsMetric", value))
        .put("version", JSONObject().put("version", "0.11.2").put("branch", "master"))
        .put("services", JSONObject().put("deviceState", JSONObject().put("started", false).put("somPowerDrawW", 4.16))
            .put("peripheralState", JSONObject().put("voltage", 13100))))
    private fun link(bluetooth: Boolean = false, internet: Boolean = false) = JSONObject().put("bluetooth", bluetooth).put("internet", internet)

    @Test fun connectionLabelsDescribeTheSelectedDeviceTransport() {
        assertEquals("Disconnected", CarDeviceState.from(event(), link()).connection)
        assertEquals("Bluetooth", CarDeviceState.from(event(), link(bluetooth = true)).connection)
        assertEquals("Internet", CarDeviceState.from(event(), link(internet = true)).connection)
        val both = CarDeviceState.from(event(), link(true, true))
        assertEquals("Bluetooth + Internet", both.connection)
        assertEquals("Ignition off", both.ignition)
        assertEquals("0.11.2 · master", both.software)
        assertEquals("13.1 V · 4.2 W", both.health)
    }
    @Test fun unknownAndStaleParamsCannotEnableTheUnitsControl() {
        val connected = link(bluetooth = true)
        for (value in listOf(true, 1, "1")) assertEquals(true, CarDeviceState.from(event(value), connected).metric)
        for (value in listOf(false, 0, "0")) assertEquals(false, CarDeviceState.from(event(value), connected).metric)
        assertNull(CarDeviceState.from(event("unknown"), connected).metric)
        assertNull(CarDeviceState.from(event(), link()).metric)
        assertNull(CarDeviceState.from(event().put("receivedAt", System.currentTimeMillis() - 6000), connected).metric)
        assertEquals("Unavailable", CarDeviceState.from(null, connected).health)
    }
    @Test fun staleStateDoesNotInventFaults() {
        val event = event()
        assertTrue(CarDeviceState.from(event, link(bluetooth = true)).notices.isEmpty())
        assertTrue(CarDeviceState.from(event, link()).notices.isEmpty())
    }
    @Test fun criticalDrivingAlertsAndFailedProcessesAreVisibleWithoutNormalBrakeWarnings() {
        val event = event()
        val services = event.getJSONObject("payload").getJSONObject("services")
        services.getJSONObject("deviceState").put("started", true)
        services.put("onroadEvents", org.json.JSONArray().put(JSONObject().put("name", "pedalPressed").put("userDisable", true).put("noEntry", true)))
        assertTrue(CarDeviceState.from(event, link(bluetooth = true)).notices.isEmpty())
        services.put("selfdriveState", JSONObject().put("alertText1", "Take control immediately").put("alertText2", "System unavailable").put("alertSize", "full").put("alertStatus", "critical"))
        services.put("managerState", JSONObject().put("processes", org.json.JSONArray().put(JSONObject().put("name", "modeld").put("shouldBeRunning", true).put("running", false))))
        val notices = CarDeviceState.from(event, link(bluetooth = true)).notices
        assertTrue(notices.first().urgent); assertTrue(notices.first().error)
        assertTrue(notices.any { it.id == "processes" && it.detail == "modeld" })
        assertTrue(CarDeviceState.from(event.put("receivedAt", System.currentTimeMillis() - 6000), link(bluetooth = true)).notices.isEmpty())
    }
    @Test fun speedsUseValidCarDataAndRespectUnitsAndEngagement() {
        val event = event()
        val payload = event.getJSONObject("payload")
        val services = payload.getJSONObject("services")
        services.getJSONObject("deviceState").put("started", true)
        val car = JSONObject().put("canValid", true).put("vEgo", 22.0).put("vEgoCluster", 22.8).put("vCruiseCluster", 90.0)
        services.put("carState", car)
        assertFalse(CarDeviceState.from(event, link(true)).engaged)
        services.put("selfdriveState", JSONObject().put("enabled", false))
        assertEquals(CarDrivingTone.NONE, CarDeviceState.from(event, link(true)).tone)
        services.getJSONObject("selfdriveState").put("enabled", true)
        payload.getJSONObject("params").put("IsMetric", true)
        val metric = CarDeviceState.from(event, link(true))
        assertEquals(82, metric.speed); assertTrue(metric.engaged); assertEquals(CarDrivingTone.ENGAGED, metric.tone)
        payload.getJSONObject("params").put("IsMetric", false)
        val imperial = CarDeviceState.from(event, link(true))
        assertEquals(51, imperial.speed)
        car.put("canValid", false)
        assertNull(CarDeviceState.from(event, link(true)).speed)
        car.put("canValid", true)
        services.getJSONObject("deviceState").put("started", false)
        val parked = CarDeviceState.from(event, link(true))
        assertEquals(0, parked.speed)
        assertFalse(parked.engaged)
        assertNull(CarDeviceState.from(event, link()).speed)
        services.getJSONObject("deviceState").remove("started")
        assertNull(CarDeviceState.from(event, link(true)).speed)
        services.getJSONObject("deviceState").put("started", false)
        assertNull(CarDeviceState.from(event.put("receivedAt", 1), link(true)).speed)
    }
    @Test fun drivingAlertsColorTheBorderOverEngagement() {
        val event = event()
        val services = event.getJSONObject("payload").getJSONObject("services")
        services.getJSONObject("deviceState").put("started", true)
        val driving = JSONObject().put("enabled", true).put("alertText1", "Pay attention").put("alertSize", "mid").put("alertStatus", "userPrompt")
        services.put("selfdriveState", driving)
        assertEquals(CarDrivingTone.WARNING, CarDeviceState.from(event, link(true)).tone)
        driving.put("alertStatus", "critical")
        assertEquals(CarDrivingTone.ERROR, CarDeviceState.from(event, link(true)).tone)
        driving.put("alertStatus", "normal")
        assertEquals(CarDrivingTone.ENGAGED, CarDeviceState.from(event, link(true)).tone)
    }
    @Test fun driverMonitoringFollowsTheVisionPolicyWhileStarted() {
        val event = event()
        val services = event.getJSONObject("payload").getJSONObject("services")
        val monitoring = JSONObject().put("activePolicy", "vision").put("alertLevel", "none").put("isRHD", false)
            .put("visionPolicyState", JSONObject().put("faceDetected", true).put("pose", JSONObject().put("pitch", -Math.PI / 30).put("yaw", 0.3)))
        services.put("driverMonitoringState", monitoring)
        assertNull(CarDeviceState.from(event, link(true)).driver)
        services.getJSONObject("deviceState").put("started", true)
        val attentive = CarDeviceState.from(event, link(true)).driver!!
        assertTrue(attentive.face); assertEquals(0, attentive.level)
        // Neutral pitch with yaw turns the cone 90 degrees, as in the app.
        assertEquals(90.0, attentive.rotation, 1e-9)
        assertEquals(-90.0, CarDeviceState.headRotation(-Math.PI / 30, 0.3, true), 1e-9)
        monitoring.put("alertLevel", "two")
        assertEquals(1, CarDeviceState.from(event, link(true)).driver!!.level)
        monitoring.put("alertLevel", "three").put("activePolicy", "wheel")
        val critical = CarDeviceState.from(event, link(true)).driver!!
        assertEquals(2, critical.level); assertFalse(critical.face)
    }
    @Test fun drivingPersonalityComesFromTheDeviceParams() {
        val event = event()
        val params = event.getJSONObject("payload").getJSONObject("params")
        assertNull(CarDeviceState.from(event, link(true)).personality)
        for ((value, expected) in listOf(2 to 2, "0" to 0, 1 to 1, 3 to null, "x" to null)) {
            params.put("LongitudinalPersonality", value)
            assertEquals(expected, CarDeviceState.from(event, link(true)).personality)
        }
        assertNull(CarDeviceState.from(event, link()).personality)
    }
}
