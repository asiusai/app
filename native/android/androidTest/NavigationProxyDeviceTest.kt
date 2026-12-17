package ai.asius.app

import ai.asius.app.core.DeviceSession
import ai.asius.app.core.NavigationClient
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

/** Opt-in bench test. Block only the device navigation HTTPS endpoint before running. */
@RunWith(AndroidJUnit4::class)
class NavigationProxyDeviceTest {
    @Test fun searchAndDeviceRoutesUsePhoneInternetOverBluetooth() = runBlocking<Unit> {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue(args.getString("navigationProxy") == "true")
        val expected = requireNotNull(args.getString("device"))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        ActivityScenario.launch(MainActivity::class.java).use {
            val session = withContext(Dispatchers.Main) { DeviceSession.get(context) }
            withTimeout(30000) {
                while (!withContext(Dispatchers.Main) { session.connection(expected).optBoolean("bluetooth") }) delay(250)
            }
            val forwarded = mutableSetOf<String>()
            val latestNavigation = AtomicReference<JSONObject?>(null)
            val remove = withContext(Dispatchers.Main) {
                assertEquals(expected, session.selectedPeer)
                session.observe { event ->
                    if (event.optString("from") == expected && event.optString("name") == "liveState") {
                        val payload = event.optJSONObject("payload")
                        payload?.optJSONObject("navigation")?.let { latestNavigation.set(it) }
                        val ids = payload?.optJSONArray("httpRequests")
                        if (ids != null) for (i in 0 until ids.length()) forwarded.add(ids.getString(i))
                    }
                }
            }
            suspend fun rpc(method: String, params: JSONObject? = null) = withContext(Dispatchers.Main) { session.call(expected, method, params, 45000) }
            suspend fun navState(): JSONObject = withTimeout(10000) {
                while (latestNavigation.get() == null) delay(100)
                latestNavigation.get()!!
            }
            suspend fun route(previousRevision: String? = null): JSONObject = withTimeout(95000) {
                while (true) {
                    val state = latestNavigation.get()
                    if (state != null && state.optString("status") == "ready" && state.optString("revision") != previousRevision) return@withTimeout state
                    if (state != null) assertNotEquals(state.toString(), "error", state.optString("status"))
                    delay(500)
                }
                @Suppress("UNREACHABLE_CODE") JSONObject()
            }
            val old = navState()
            assertEquals("Bench test requires no active navigation", "idle", old.optString("status"))
            try {
                val start = System.nanoTime()
                val searchSession = UUID.randomUUID().toString()
                val found = rpc("searchNavigation", JSONObject().put("query", "Tartu Raekoja plats").put("session", searchSession)
                    .put("latitude", 58.356).put("longitude", 26.742)) as JSONObject
                val suggestion = found.getJSONArray("suggestions").getJSONObject(0)
                val place = rpc("retrieveNavigationLocation", JSONObject().put("mapboxId", suggestion.getString("mapbox_id")).put("session", searchSession)) as JSONObject
                Log.i("AsiusNavigationTest", "Search and retrieve completed in ${(System.nanoTime() - start) / 1000000} ms")
                val destination = JSONObject(place.toString()).put("name", "Navigation forwarding test").put("address", "Tartu")
                rpc("setNavigationDestination", JSONObject().put("destination", destination))
                val first = route()
                val payload = withContext(Dispatchers.Main) { NavigationClient(session).route(expected, first.getString("revision")) }
                assertTrue(payload.getJSONObject("geometry").getJSONArray("coordinates").length() >= 2)
                assertTrue(payload.getDouble("distance") > 0)
                Log.i("AsiusNavigationTest", "Device accepted route: ${payload.getDouble("distance")} m")
                // A destination replacement must cause a new device request and accepted revision.
                destination.put("longitude", place.getDouble("longitude") + 0.01)
                rpc("setNavigationDestination", JSONObject().put("destination", destination))
                val second = route(first.getString("revision"))
                assertNotEquals(first.getString("revision"), second.getString("revision"))
                assertEquals(destination.getDouble("longitude"), second.getJSONObject("destination").getDouble("longitude"), 0.000001)
                assertTrue("Expected search, retrieve, initial route and replacement to use the phone", withContext(Dispatchers.Main) { forwarded.size >= 4 })
                Log.i("AsiusNavigationTest", "PASS: ${forwarded.size} device requests forwarded over Bluetooth")
            } finally {
                rpc("setNavigationDestination", JSONObject().put("destination", JSONObject.NULL))
                withContext(Dispatchers.Main) { remove() }
            }
        }
    }
}
