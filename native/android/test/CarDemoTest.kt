package ai.asius.app.core

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CarDemoTest {
    private val route = """{"distance":1100,"duration":120,"geometry":{"coordinates":[[24.7536,59.437],[24.7636,59.437],[24.7736,59.437]]},"legs":[{"steps":[{"distance":500,"maneuver":{"type":"depart","instruction":"Head east"},"bannerInstructions":[{"primary":{"text":"Main Street","type":"turn","modifier":"right"}}]},{"distance":600,"maneuver":{"type":"turn","modifier":"right","instruction":"Turn right onto Main Street"}},{"distance":0,"maneuver":{"type":"arrive","instruction":"You have arrived"}}]}]}"""
    private fun destination() = NavPoint(59.437, 24.7736).json().put("name", "Main Street").put("address", "Tallinn")
    private fun demo() = CarDemo { _, _ -> JSONObject("{\"routes\":[$route]}") }

    @Test fun startsWithoutPairingOrGps() = runBlocking {
        val demo = demo()
        assertTrue(demo.state().fresh); assertNotNull(demo.state().position)
        assertNull(demo.state().destination); assertNull(demo.state().instruction)
        assertEquals(3, demo.search("", "search-session").size)
        assertEquals("Demo - no device connected", demo.device().connection)
    }
    @Test fun selectedDestinationDrivesAlongTheReturnedRouteAndArrives() = runBlocking {
        val demo = demo()
        demo.navigate(destination())
        val initial = demo.state()
        assertEquals(NavPoint.parse(destination()), initial.destination)
        assertEquals(initial.destination, demo.route.last())
        assertEquals("Main Street", initial.instruction!!.getString("maneuverPrimaryText"))
        demo.advance(1.0)
        assertNotEquals(initial.position, demo.state().position)
        assertTrue(demo.state().instruction!!.getDouble("distanceRemaining") < initial.instruction!!.getDouble("distanceRemaining"))
        demo.advance(10000.0)
        val arrived = demo.state()
        assertEquals(arrived.destination!!.latitude, arrived.position!!.latitude, 0.000001)
        assertEquals(arrived.destination!!.longitude, arrived.position!!.longitude, 0.000001)
        assertEquals(0.0, arrived.instruction!!.getDouble("distanceRemaining"), 0.0)
        assertEquals("You have arrived", arrived.instruction!!.getString("maneuverPrimaryText"))
        assertEquals(0, demo.device().speed)
    }
    @Test fun stoppingClearsGuidanceAndRetainsTheLastPosition() = runBlocking {
        val demo = demo()
        demo.navigate(destination()); demo.advance(10.0)
        val position = demo.state().position
        demo.stop(); demo.advance(100.0)
        assertFalse(demo.active); assertNull(demo.state().instruction); assertTrue(demo.route.isEmpty())
        assertEquals(position, demo.state().position)
    }
    @Test fun unitsChangeWithoutRestartingTheTrip() = runBlocking {
        val demo = demo()
        demo.navigate(destination()); demo.advance(3.0)
        val position = demo.state().position
        assertEquals(43, demo.device().speed)
        demo.metric = false
        assertEquals(27, demo.device().speed); assertEquals(position, demo.state().position); assertFalse(demo.state().metric)
    }
    @Test fun searchAndRetrievalUseThePublicMapProtocol() = runBlocking {
        val requests = mutableListOf<Pair<String, Map<String, String>>>()
        val demo = CarDemo { path, params ->
            requests.add(path to params)
            if (path.endsWith("suggest")) JSONObject("""{"suggestions":[{"mapbox_id":"place.test","name":"Main Street","full_address":"Tallinn"}]}""")
            else JSONObject("""{"features":[{"geometry":{"coordinates":[24.7736,59.437]}}]}""")
        }
        val suggestion = demo.search("Main Street", "session-one").single()
        val result = demo.retrieve(suggestion, "session-one")
        assertEquals(NavPoint.parse(destination()), NavPoint.parse(result))
        assertEquals("Main Street", result.getString("name"))
        assertEquals("session-one", requests[0].second["session_token"])
        assertEquals("Main Street", requests[0].second["q"])
        assertTrue(requests[1].first.endsWith("/place.test"))
        demo.retrieve(destination(), "session-one")
        assertEquals(2, requests.size)
    }
    @Test fun failedRouteCannotReplaceTheCurrentTrip() = runBlocking {
        var fail = false
        val demo = CarDemo { _, _ -> if (fail) JSONObject("{\"routes\":[]}") else JSONObject("{\"routes\":[$route]}") }
        demo.navigate(destination())
        val before = demo.state().destination
        fail = true
        try { demo.navigate(destination().put("longitude", 25)); fail("Accepted a missing route") } catch (_: IllegalStateException) { }
        assertEquals(before, demo.state().destination)
    }
    @Test fun distantDestinationStartsSimulatedDriveNearby() = runBlocking {
        val paths = mutableListOf<String>()
        val demo = CarDemo { path, _ ->
            paths.add(path)
            JSONObject("{\"routes\":[$route]}")
        }
        demo.navigate(NavPoint(37.422, -122.084).json().put("name", "Googleplex").put("address", "Mountain View"))
        assertEquals(1, paths.size)
        // Must start near California, not from Tartu (26.74, 58.36).
        assertTrue("Expected nearby California start, got ${paths[0]}", paths[0].contains("-122.") && paths[0].contains("37.40"))
        assertTrue(demo.active)
    }
}
