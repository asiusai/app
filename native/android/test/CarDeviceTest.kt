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
    @Test fun absentGpuIsAStatusAndStaleStateDoesNotInventFaults() {
        val event = event()
        val device = event.getJSONObject("payload").getJSONObject("services").getJSONObject("deviceState")
        device.put("chestnutPresent", false)
        val state = CarDeviceState.from(event, link(bluetooth = true))
        assertEquals(false, state.gpu)
        assertTrue(state.notices.isEmpty())
        device.put("chestnutPresent", true)
        assertEquals(true, CarDeviceState.from(event, link(internet = true)).gpu)
        assertNull(CarDeviceState.from(event, link()).gpu)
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
    @Test fun speedsUseValidCarDataAndRespectUnitsAndUnavailableCruise() {
        val event = event()
        val payload = event.getJSONObject("payload")
        val services = payload.getJSONObject("services")
        services.getJSONObject("deviceState").put("started", true)
        val car = JSONObject().put("canValid", true).put("vEgo", 22.0).put("vEgoCluster", 22.8).put("vCruiseCluster", 90.0)
        services.put("carState", car)
        assertNull(CarDeviceState.from(event, link(true)).cruise)
        services.put("selfdriveState", JSONObject().put("enabled", false))
        assertNull(CarDeviceState.from(event, link(true)).cruise)
        services.getJSONObject("selfdriveState").put("enabled", true)
        payload.getJSONObject("params").put("IsMetric", true)
        val metric = CarDeviceState.from(event, link(true))
        assertEquals(82, metric.speed); assertEquals(90, metric.cruise)
        payload.getJSONObject("params").put("IsMetric", false)
        val imperial = CarDeviceState.from(event, link(true))
        assertEquals(51, imperial.speed); assertEquals(56, imperial.cruise)
        car.put("vCruiseCluster", 255)
        assertNull(CarDeviceState.from(event, link(true)).cruise)
        car.put("canValid", false)
        assertNull(CarDeviceState.from(event, link(true)).speed)
        car.put("canValid", true)
        services.getJSONObject("deviceState").put("started", false)
        val parked = CarDeviceState.from(event, link(true))
        assertEquals(0, parked.speed)
        assertNull(parked.cruise)
        assertNull(CarDeviceState.from(event, link()).speed)
        services.getJSONObject("deviceState").remove("started")
        assertNull(CarDeviceState.from(event, link(true)).speed)
        services.getJSONObject("deviceState").put("started", false)
        assertNull(CarDeviceState.from(event.put("receivedAt", 1), link(true)).speed)
    }
}
