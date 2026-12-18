package ai.asius.app.car

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.PixelFormat
import android.graphics.Rect
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import androidx.car.app.OnDoneCallback
import androidx.car.app.SurfaceContainer
import androidx.car.app.model.Action
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.testing.SessionController
import androidx.car.app.testing.TestAppManager
import androidx.car.app.testing.TestCarContext
import androidx.car.app.testing.TestScreenManager
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch

/**
 * The real car session with Google's test host: the Camera map button switches to live video and back to the map.
 * No device stream: the frames are a still road image (`-e frame <png in the app's files folder>`), or none.
 * PNGs go to the app's external files folder, `car-toggle/`.
 */
@RunWith(AndroidJUnit4::class)
class CarCameraToggleTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun toggle(carContext: TestCarContext): Action {
        lateinit var action: Action
        instrumentation.runOnMainSync {
            val template = carContext.getCarService(TestScreenManager::class.java).top.onGetTemplate() as NavigationTemplate
            val actions = template.actionStrip!!.actions
            assertTrue("The top row holds at most four buttons", actions.size <= 4)
            action = actions.first { it.icon?.icon?.resId in setOf(ai.asius.app.R.drawable.ic_car_camera, ai.asius.app.R.drawable.ic_car_map) }
        }
        return action
    }
    private fun icon(action: Action) = action.icon?.icon?.resId
    private fun click(action: Action) {
        instrumentation.runOnMainSync { action.onClickDelegate!!.sendClick(object : OnDoneCallback {}) }
        instrumentation.waitForIdleSync()
    }

    @Test fun cameraButtonSwitchesBetweenMapAndVideo() {
        val output = File(context.getExternalFilesDir(null), "car-toggle").apply { deleteRecursively(); mkdirs() }
        val width = 1190; val height = 700
        val handler = Handler(Looper.getMainLooper())
        lateinit var carContext: TestCarContext
        lateinit var controller: CarController
        lateinit var session: SessionController
        instrumentation.runOnMainSync {
            controller = CarController.acquire(context)
            CarFixture.freeze(controller)
            // The emulator has no paired device. Mark the fixture device as selected, as after pairing.
            CarController::class.java.getDeclaredField("initialized").apply { isAccessible = true }.setBoolean(controller, true)
            CarFixture.show(controller, "guidance")
            carContext = TestCarContext.createCarContext(context)
            session = SessionController(AsiusCarAppService().onCreateSession(), carContext, Intent())
            session.moveToState(Lifecycle.State.RESUMED)
        }
        val keepFresh = object : Runnable { override fun run() { CarFixture.show(controller, "guidance"); handler.postDelayed(this, 250) } }
        handler.post(keepFresh)
        val frames = HandlerThread("car-toggle").apply { start() }
        val frameHandler = Handler(frames.looper)
        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
        var latest: android.media.Image? = null
        reader.setOnImageAvailableListener({ source -> source.acquireLatestImage()?.let { image -> latest?.close(); latest = image } }, frameHandler)
        fun save(name: String) {
            val saved = CountDownLatch(1)
            frameHandler.post {
                latest?.let {
                    val plane = it.planes[0]
                    val padded = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, height, Bitmap.Config.ARGB_8888)
                    padded.copyPixelsFromBuffer(plane.buffer.rewind())
                    File(output, "$name.png").outputStream().use { file -> Bitmap.createBitmap(padded, 0, 0, width, height).compress(Bitmap.CompressFormat.PNG, 100, file) }
                }
                saved.countDown()
            }
            saved.await()
        }
        try {
            instrumentation.runOnMainSync {
                val surface = carContext.getCarService(TestAppManager::class.java).surfaceCallback!!
                surface.onSurfaceAvailable(SurfaceContainer(reader.surface, width, height, 160))
                surface.onVisibleAreaChanged(CarFixture.DHU_FREE_AREA); surface.onStableAreaChanged(CarFixture.DHU_FREE_AREA)
            }
            Thread.sleep(7000)
            save("1-map")
            val camera = toggle(carContext)
            assertEquals(ai.asius.app.R.drawable.ic_car_camera, icon(camera))

            click(camera)
            val map = toggle(carContext)
            assertEquals("Camera mode shows the Map button", ai.asius.app.R.drawable.ic_car_map, icon(map))
            Thread.sleep(3000)
            save("2-camera-no-device")
            val live = session.session.javaClass.getDeclaredField("live").apply { isAccessible = true }.get(session.session) as CarLiveVideo
            assertNotNull("Without a device the camera reports why it has no video", live.status)
            InstrumentationRegistry.getArguments().getString("frame")?.let { BitmapFactory.decodeFile(it) }?.let { still ->
                val buffer = CarFixture.i420(context, still)
                CarFixture.play(live, buffer)
                buffer.release()
                save("3-camera")
                // The Wide button among the map buttons shows the wide camera.
                lateinit var wide: Action
                instrumentation.runOnMainSync {
                    val template = carContext.getCarService(TestScreenManager::class.java).top.onGetTemplate() as NavigationTemplate
                    wide = template.mapActionStrip!!.actions.first { it.icon?.icon?.resId == ai.asius.app.R.drawable.ic_car_cam_wide }
                }
                click(wide)
                assertEquals(1, live.camera)
                Thread.sleep(500)
                save("4-camera-wide")
            }

            click(map)
            assertEquals("Map mode shows the Camera button again", ai.asius.app.R.drawable.ic_car_camera, icon(toggle(carContext)))
            Thread.sleep(6000)
            save("5-map-again")
        } finally {
            instrumentation.runOnMainSync {
                handler.removeCallbacks(keepFresh)
                session.moveToState(Lifecycle.State.DESTROYED)
            }
            frameHandler.post { latest?.close(); latest = null; reader.close() }
            frames.quitSafely(); frames.join()
        }
    }
}
