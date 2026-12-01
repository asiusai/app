package ai.asius.app.car

import ai.asius.app.core.*
import android.content.*
import android.os.Handler
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.cancelChildren
import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Manual DHU screenshot fixture. Installed only in the test APK; never sends device commands. */
@RunWith(AndroidJUnit4::class)
class CarUiPreviewTest {
    @Test fun previewCarScreens() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("carPreview") == "true")
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val stopped = CountDownLatch(1)
        val handler = Handler(Looper.getMainLooper())
        var scene = "guidance"
        lateinit var controller: CarController
        fun field(name: String) = CarController::class.java.getDeclaredField(name).apply { isAccessible = true }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val next = intent.getStringExtra("scene") ?: return
                android.util.Log.i("CarUiPreview", "Scene: $next")
                if (next == "stop") stopped.countDown()
                else if (next in setOf("guidance", "home", "preview", "warning", "error", "gpu_off", "disconnected")) scene = next
            }
        }
        instrumentation.runOnMainSync {
            controller = CarController.acquire(context)
            // Freeze the car view model, not the native device session. The phone remains connected.
            @Suppress("UNCHECKED_CAST")
            (field("unsubscribe").get(controller) as? (() -> Unit))?.invoke()
            field("unsubscribe").set(controller, null)
            controller.scope.coroutineContext.cancelChildren()
            context.registerReceiver(receiver, IntentFilter("ai.asius.app.test.CAR_SCENE"), Context.RECEIVER_EXPORTED)
        }
        val render = object : Runnable {
            override fun run() {
                val event = JSONObject("""{"payload":{"params":{"IsMetric":true,"NavDestination":{"latitude":59.436,"longitude":24.751}},"version":{"version":"0.11.2","branch":"master"},"services":{"deviceState":{"started":true,"chestnutPresent":true,"somPowerDrawW":8.7,"cpuTempC":[49.0]},"peripheralState":{"voltage":13800},"gpsLocation":{"hasFix":true,"latitude":59.429657,"longitude":24.747566,"speed":15,"bearingDeg":27.26},"navInstruction":{"maneuverPrimaryText":"Tatari","maneuverSecondaryText":"Tallinn Airport","maneuverType":"turn","maneuverModifier":"right","maneuverDistance":59,"distanceRemaining":4340.982,"timeRemaining":703.831}}}}""")
                event.put("receivedAt", System.currentTimeMillis())
                val services = event.getJSONObject("payload").getJSONObject("services")
                services.getJSONObject("gpsLocation").put("unixTimestampMillis", System.currentTimeMillis())
                services.getJSONObject("deviceState").put("chestnutPresent", scene != "gpu_off")
                services.put("carState", JSONObject().put("canValid", true).put("vEgo", 22.0).put("vEgoCluster", 22.8).put("vCruiseCluster", 90.0))
                services.put("selfdriveState", JSONObject().put("enabled", true))
                if (scene == "warning" || scene == "error") services.put("selfdriveState", JSONObject()
                    .put("enabled", true)
                    .put("alertText1", if (scene == "error") "Take control immediately" else "Pay attention")
                    .put("alertText2", if (scene == "error") "System unavailable" else "Driver monitoring")
                    .put("alertSize", "mid").put("alertStatus", if (scene == "error") "critical" else "userPrompt"))
                if (scene == "home" || scene == "preview") {
                    services.getJSONObject("deviceState").put("started", false)
                    services.remove("navInstruction")
                    if (scene == "home") event.getJSONObject("payload").getJSONObject("params").remove("NavDestination")
                }
                if (scene == "disconnected") event.put("receivedAt", System.currentTimeMillis() - 10000)
                val navigation = CarNavigationState.from(event)
                val device = CarDeviceState.from(event, JSONObject().put("bluetooth", scene != "disconnected").put("internet", scene != "disconnected"))
                check(scene == "disconnected" || scene == "home" || scene == "preview" || (navigation.position != null && navigation.instruction != null && device.speed == 82))
                field("state").set(controller, navigation)
                field("device").set(controller, device)
                field("destinationName").set(controller, "Tallinn Airport")
                field("preview").set(controller, JSONObject().put("distance", 4340.982).put("duration", 703.831))
                val coordinates = JSONArray(AutoRoute.COORDINATES)
                field("route").set(controller, if (scene == "home") emptyList<NavPoint>() else (0 until coordinates.length()).map {
                    val point = coordinates.getJSONArray(it); NavPoint(point.getDouble(1), point.getDouble(0))
                })
                CarController::class.java.getDeclaredMethod("changed").apply { isAccessible = true }.invoke(controller)
                handler.postDelayed(this, 500)
            }
        }
        try {
            handler.post(render)
            android.util.Log.i("CarUiPreview", "Ready: simulated navigation; no device commands")
            stopped.await(600, TimeUnit.SECONDS)
        } finally {
            instrumentation.runOnMainSync { handler.removeCallbacks(render); context.unregisterReceiver(receiver); controller.close() }
        }
    }
}
