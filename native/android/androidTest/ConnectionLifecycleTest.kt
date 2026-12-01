package ai.asius.app

import ai.asius.app.core.DeviceSession
import android.app.ActivityManager
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeFalse
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt-in hardware test. Uses existing pairings. */
@RunWith(AndroidJUnit4::class)
class ConnectionLifecycleTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private fun state(): JSONObject {
        var result = JSONObject()
        instrumentation.runOnMainSync { result = DeviceSession.get(instrumentation.targetContext).snapshot() }
        return result
    }
    @Suppress("DEPRECATION")
    private fun serviceRunning() = instrumentation.targetContext.getSystemService(ActivityManager::class.java)
        .getRunningServices(100).any { it.service.className == BackgroundConnectionService::class.java.name && it.foreground }
    private fun waitFor(message: String, seconds: Int = 30, condition: () -> Boolean) {
        repeat(seconds * 4) { if (condition()) return; Thread.sleep(250) }
        assertTrue(message, condition())
    }
    @Test fun backgroundKeepsBluetoothUntilTaskCloses() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("connectionLifecycle") == "true")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitFor("Saved device did not reconnect") { state().getJSONObject("bluetooth").optBoolean("connected") }
            assumeFalse(state().getJSONObject("diagnostics").optBoolean("carActive"))
            waitFor("Foreground service did not start") { serviceRunning() }
            val before = state().getJSONObject("diagnostics").getInt("bluetoothAttempts")
            scenario.moveToState(Lifecycle.State.CREATED)
            Thread.sleep(12000)
            assertFalse(state().getJSONObject("diagnostics").optBoolean("active"))
            assertTrue(state().getJSONObject("bluetooth").optBoolean("connected"))
            assertTrue(state().getJSONObject("diagnostics").optBoolean("phoneSessionOpen"))
            assertEquals(before, state().getJSONObject("diagnostics").getInt("bluetoothAttempts"))
            assertTrue(serviceRunning())
            scenario.moveToState(Lifecycle.State.RESUMED)
            scenario.onActivity { it.finishAndRemoveTask() }
            waitFor("Closing task did not stop phone session") { !state().getJSONObject("diagnostics").optBoolean("phoneSessionOpen") }
            waitFor("Foreground service stayed running") { !serviceRunning() }
            assertFalse(state().getJSONObject("bluetooth").optBoolean("connected"))
        }
    }
    @Test fun lockedScreenKeepsBluetoothTelemetry() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("connectionLifecycle") == "true")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitFor("Saved device did not reconnect") { state().getJSONObject("bluetooth").optBoolean("connected") }
            assumeFalse(state().getJSONObject("diagnostics").optBoolean("carActive"))
            waitFor("Foreground service did not start") { serviceRunning() }
            val diagnostics = state().getJSONObject("diagnostics")
            try {
                instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_HOME").close()
                waitFor("App did not enter background") { !state().getJSONObject("diagnostics").optBoolean("active") }
                instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_SLEEP").close()
                Thread.sleep(30000)
                val after = state()
                assertFalse(instrumentation.targetContext.getSystemService(android.os.PowerManager::class.java).isInteractive)
                assertTrue(after.getJSONObject("bluetooth").optBoolean("connected"))
                assertTrue(serviceRunning())
                assertEquals(diagnostics.getInt("bluetoothAttempts"), after.getJSONObject("diagnostics").getInt("bluetoothAttempts"))
                assertTrue("No fresh Bluetooth telemetry while locked", after.getJSONObject("diagnostics").getInt("messagesReceived") > diagnostics.getInt("messagesReceived"))
            } finally {
                instrumentation.uiAutomation.executeShellCommand("input keyevent KEYCODE_WAKEUP").close()
            }
        }
    }
    @Test fun backgroundStopsAfterBluetoothGracePeriod() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("connectionLifecycle") == "true")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitFor("Saved device did not reconnect") { state().getJSONObject("bluetooth").optBoolean("connected") }
            assumeFalse(state().getJSONObject("diagnostics").optBoolean("carActive"))
            waitFor("Foreground service did not start") { serviceRunning() }
            scenario.moveToState(Lifecycle.State.CREATED)
            // Disable the radio through the shell; restore it even after assertion failure.
            try {
                instrumentation.uiAutomation.executeShellCommand("svc bluetooth disable").close()
                waitFor("Bluetooth outage did not end background session", 80) { !state().getJSONObject("diagnostics").optBoolean("phoneSessionOpen") }
                waitFor("Foreground service stayed running") { !serviceRunning() }
            } finally {
                instrumentation.uiAutomation.executeShellCommand("svc bluetooth enable").close()
                scenario.moveToState(Lifecycle.State.RESUMED)
            }
        }
    }
}
