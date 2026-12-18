package ai.asius.app.car

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.PixelFormat
import android.graphics.Rect
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import androidx.car.app.SurfaceContainer
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Renders the car map surface (map, route, markers, driving display) for each simulated scene, without a car host.
 * Run with `-e carRender true`. PNG files go to the app's external files folder, `car-render/`.
 * Host templates (cards, buttons, alerts) are not in these images; the visible area copies the DHU navigation layout.
 */
@RunWith(AndroidJUnit4::class)
class CarMapRenderTest {
    @Test fun renderCarMap() {
        val arguments = InstrumentationRegistry.getArguments()
        assumeTrue(arguments.getString("carRender") == "true")
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val width = 1190; val height = 700; val dpi = 160
        val output = File(context.getExternalFilesDir(null), "car-render").apply { deleteRecursively(); mkdirs() }
        val scenes = arguments.getString("scenes")?.split(',') ?: listOf("guidance", "warning", "error", "preview", "home", "disconnected")
        val handler = Handler(Looper.getMainLooper())
        lateinit var controller: CarController
        instrumentation.runOnMainSync { controller = CarController.acquire(context); CarFixture.freeze(controller) }
        try {
            // One map for all scenes, as in a car: later scenes keep the last known position.
            run {
                val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
                // Keep only the newest frame, so the renderer never waits for a free buffer.
                val frames = android.os.HandlerThread("car-render").apply { start() }
                val frameHandler = Handler(frames.looper)
                var latest: android.media.Image? = null
                reader.setOnImageAvailableListener({ source -> source.acquireLatestImage()?.let { image -> latest?.close(); latest = image } }, frameHandler)
                lateinit var map: CarMap
                var scene = scenes.first()
                val keepFresh = object : Runnable {
                    override fun run() { CarFixture.show(controller, scene); map.draw(); handler.postDelayed(this, 250) }
                }
                instrumentation.runOnMainSync {
                    CarFixture.show(controller, scene)
                    map = CarMap(controller, context)
                    map.onSurfaceAvailable(SurfaceContainer(reader.surface, width, height, dpi))
                    map.onVisibleAreaChanged(CarFixture.DHU_FREE_AREA); map.onStableAreaChanged(CarFixture.DHU_FREE_AREA)
                    handler.post(keepFresh)
                }
                fun save(name: String) {
                    val saved = java.util.concurrent.CountDownLatch(1)
                    frameHandler.post {
                        latest?.let {
                            val plane = it.planes[0]
                            val padded = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, height, Bitmap.Config.ARGB_8888)
                            padded.copyPixelsFromBuffer(plane.buffer.rewind())
                            val bitmap = Bitmap.createBitmap(padded, 0, 0, width, height)
                            File(output, "$name.png").outputStream().use { file -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, file) }
                        }
                        saved.countDown()
                    }
                    saved.await()
                }
                for (next in scenes) {
                    instrumentation.runOnMainSync { scene = next }
                    Thread.sleep(arguments.getString("waitMs")?.toLongOrNull() ?: 6000)
                    save(next)
                }
                // Live camera: still images (`-e frame <road png>`, `-e wideFrame <wide png>`) go through the same sink as decoded
                // WebRTC frames. `-e state <json>` is the stream's inCarState for the lane overlay, for example from the same drive's rlog.
                val state = arguments.getString("state")?.let { org.json.JSONObject(File(it).readText()) } ?: CarFixture.laneState()
                val stills = listOfNotNull(arguments.getString("frame")?.let { 0 to it }, arguments.getString("wideFrame")?.let { 1 to it })
                if (stills.isNotEmpty()) {
                    lateinit var video: CarLiveVideo
                    instrumentation.runOnMainSync {
                        scene = "guidance"
                        video = CarLiveVideo(context, controller.core, controller.peer) { map.draw() }
                        map.showVideo(video)
                    }
                    for ((camera, file) in stills) {
                        val buffer = CarFixture.i420(context, BitmapFactory.decodeFile(file))
                        instrumentation.runOnMainSync { video.selectCamera(camera) }
                        CarFixture.play(video, buffer, 6)
                        instrumentation.runOnMainSync { CarFixture.setState(video, state) }
                        CarFixture.play(video, buffer, 10)
                        save(if (camera == 0) "camera" else "camera-wide")
                        buffer.release()
                    }
                    instrumentation.runOnMainSync { map.showVideo(null); video.close() }
                }
                instrumentation.runOnMainSync { handler.removeCallbacks(keepFresh); map.close() }
                frameHandler.post { latest?.close(); latest = null; reader.close() }
                frames.quitSafely(); frames.join()
            }
        } finally {
            instrumentation.runOnMainSync { controller.close() }
        }
    }
}
