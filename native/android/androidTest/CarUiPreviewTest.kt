package ai.asius.app.car

import android.content.*
import android.os.Handler
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val next = intent.getStringExtra("scene") ?: return
                android.util.Log.i("CarUiPreview", "Scene: $next")
                if (next == "stop") stopped.countDown()
                else if (next in CarFixture.SCENES) scene = next
            }
        }
        instrumentation.runOnMainSync {
            controller = CarController.acquire(context)
            CarFixture.freeze(controller)
            context.registerReceiver(receiver, IntentFilter("ai.asius.app.test.CAR_SCENE"), Context.RECEIVER_EXPORTED)
        }
        // Camera screenshots use the app's demo drive instead of a device stream: demo-road/wide/driver.png and
        // demo-state-road/wide.json (its inCarState, for the lane overlay) in the app's files folder.
        val files = context.getExternalFilesDir(null)
        val stills = listOf("road", "wide", "driver").map { java.io.File(files, "demo-$it.png") }
        if (stills.all { it.exists() }) {
            val buffers = stills.map { CarFixture.i420(context, android.graphics.BitmapFactory.decodeFile(it.path)) }
            val states = listOf("road", "wide").map { name -> java.io.File(files, "demo-state-$name.json").takeIf { it.exists() }?.let { org.json.JSONObject(it.readText()) } }
            val closed = CarLiveVideo::class.java.getDeclaredField("closed").apply { isAccessible = true }
            CarLiveVideo.testSource = { video ->
                kotlin.concurrent.thread(name = "demo-camera") {
                    while (!(closed.get(video) as Boolean)) {
                        val camera = video.camera
                        handler.post { CarFixture.setState(video, states.getOrNull(camera)) }
                        CarFixture.play(video, buffers[camera], 1)
                    }
                }
            }
        }
        val render = object : Runnable {
            override fun run() {
                CarFixture.show(controller, scene)
                handler.postDelayed(this, 500)
            }
        }
        try {
            handler.post(render)
            android.util.Log.i("CarUiPreview", "Ready: simulated navigation; no device commands")
            stopped.await(600, TimeUnit.SECONDS)
        } finally {
            instrumentation.runOnMainSync { handler.removeCallbacks(render); context.unregisterReceiver(receiver); controller.close() }
            CarLiveVideo.testSource = null
        }
    }
}
