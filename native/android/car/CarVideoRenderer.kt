package ai.asius.app.car

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import org.webrtc.EglBase
import org.webrtc.GlRectDrawer
import org.webrtc.VideoFrame
import org.webrtc.VideoFrameDrawer
import org.webrtc.VideoSink
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Draws live video on the car surface, cropped to fill it, then openpilot's lane overlay, then the driving display. */
class CarVideoRenderer(private val shared: EglBase.Context, private val surface: Surface, private val width: Int, private val height: Int) : VideoSink {
    private val thread = HandlerThread("car-video").apply { start() }
    private val handler = Handler(thread.looper)
    private var egl: EglBase? = null
    private var attached = false
    private var attempts = 0
    private val drawer = GlRectDrawer()
    private val frames = VideoFrameDrawer()
    private val matrix = Matrix()
    private val latest = AtomicReference<VideoFrame?>(null)
    private val scheduled = AtomicBoolean(false)
    private val released = AtomicBoolean(false)
    private var shown: VideoFrame? = null
    /** A bitmap layer on top of the video: its texture and whether the bitmap changed since the last upload. */
    private class Layer { var bitmap: Bitmap? = null; var changed = false; var texture = 0; var texWidth = 0; var texHeight = 0 }
    private val model = Layer()
    private val hud = Layer()
    // Two model buffers: one is drawn on the main thread while the other is uploaded here.
    private val modelBuffers = Array(2) { Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888) }
    private val modelCanvases = Array(2) { Canvas(modelBuffers[it]) }
    private val modelBuffersLock = Any()
    private var modelNext = 0
    private val modelBusy = AtomicBoolean(false)
    /** Size of the shown video frame, for the overlay's projection. 0 before the first frame. */
    @Volatile var frameWidth = 0; private set
    @Volatile var frameHeight = 0; private set
    // Bitmap rows start at the top; GL textures start at the bottom.
    private val flip = floatArrayOf(1f, 0f, 0f, 0f, 0f, -1f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 1f, 0f, 1f)

    init { handler.post { attach() } }

    /** The map's renderer may still hold the surface for a moment after it stops. Retry for up to 2 s. */
    private fun attach() {
        if (released.get()) return
        val base = egl ?: EglBase.create(shared, EglBase.CONFIG_RGBA).also { egl = it }
        try {
            base.createSurface(surface); base.makeCurrent(); attached = true
            render()
        } catch (e: RuntimeException) {
            if (++attempts < 40) handler.postDelayed(::attach, 50) else android.util.Log.w("CarVideoRenderer", "Cannot draw on the car surface", e)
        }
    }

    /** Keep only the newest frame, so a slow car display never builds a queue. */
    override fun onFrame(frame: VideoFrame) {
        if (released.get()) return
        frame.retain()
        latest.getAndSet(frame)?.release()
        if (scheduled.compareAndSet(false, true)) handler.post {
            scheduled.set(false)
            latest.getAndSet(null)?.let { shown?.release(); shown = it; frameWidth = it.rotatedWidth; frameHeight = it.rotatedHeight }
            render()
        }
    }

    fun setOverlay(bitmap: Bitmap) {
        if (released.get()) return
        handler.post { if (!released.get()) { hud.bitmap = bitmap; hud.changed = true; render() } }
    }

    /** Clear a stale frozen video frame and its lane overlay when the stream fails or stalls. */
    fun clearFrame() {
        if (released.get()) return
        handler.post {
            shown?.release(); shown = null
            latest.getAndSet(null)?.release()
            model.bitmap = null
            frameWidth = 0; frameHeight = 0
            render()
        }
    }

    /** Draw the lane overlay into a free buffer, or clear it with null. Skips while the previous one is not uploaded yet. */
    fun drawModel(draw: ((Canvas) -> Unit)?) {
        if (released.get()) return
        if (draw == null) { handler.post { if (!released.get()) { model.bitmap = null; render() } }; return }
        val pair = synchronized(modelBuffersLock) {
            if (released.get() || !modelBusy.compareAndSet(false, true)) return
            val slot = modelNext; modelNext = 1 - modelNext
            val bitmap = modelBuffers[slot]
            try {
                bitmap.eraseColor(Color.TRANSPARENT)
                draw(modelCanvases[slot])
                slot to bitmap
            } catch (error: Throwable) {
                modelBusy.set(false)
                throw error
            }
        }
        handler.post {
            if (!released.get()) { model.bitmap = pair.second; model.changed = true; render() }
            modelBusy.set(false)
        }
    }

    private fun drawLayer(layer: Layer) {
        val bitmap = layer.bitmap ?: return
        if (layer.texture == 0) {
            val ids = IntArray(1); GLES20.glGenTextures(1, ids, 0); layer.texture = ids[0]
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, layer.texture)
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
            layer.changed = true
        }
        if (layer.changed) {
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, layer.texture)
            if (layer.texWidth == bitmap.width && layer.texHeight == bitmap.height) {
                GLUtils.texSubImage2D(GLES20.GL_TEXTURE_2D, 0, 0, 0, bitmap)
            } else {
                GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
                layer.texWidth = bitmap.width
                layer.texHeight = bitmap.height
            }
            layer.changed = false
        }
        // Android bitmaps have premultiplied alpha.
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        drawer.drawRgb(layer.texture, flip, width, height, 0, 0, width, height)
        GLES20.glDisable(GLES20.GL_BLEND)
    }

    private fun render() {
        val egl = egl?.takeIf { attached } ?: return
        GLES20.glViewport(0, 0, width, height)
        GLES20.glClearColor(0f, 0f, 0f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        shown?.let { frame ->
            // Fill the surface and crop the longer side, like the app's camera view.
            val frameAspect = frame.rotatedWidth.toFloat() / frame.rotatedHeight
            val surfaceAspect = width.toFloat() / height
            matrix.reset()
            matrix.preTranslate(0.5f, 0.5f)
            if (frameAspect > surfaceAspect) matrix.preScale(surfaceAspect / frameAspect, 1f) else matrix.preScale(1f, frameAspect / surfaceAspect)
            matrix.preTranslate(-0.5f, -0.5f)
            frames.drawFrame(frame, drawer, matrix, 0, 0, width, height)
        }
        drawLayer(model)
        drawLayer(hud)
        egl.swapBuffers()
    }

    /** Free the surface before the map takes it again. */
    fun release() {
        if (!released.compareAndSet(false, true)) return
        val done = CountDownLatch(1)
        handler.post {
            shown?.release(); shown = null
            latest.getAndSet(null)?.release()
            handler.removeCallbacksAndMessages(null)
            if (attached) {
                listOf(model, hud).filter { it.texture != 0 }.forEach { GLES20.glDeleteTextures(1, intArrayOf(it.texture), 0) }
                drawer.release(); frames.release()
            }
            synchronized(modelBuffersLock) { modelBuffers.forEach { if (!it.isRecycled) it.recycle() } }
            egl?.release(); egl = null; attached = false
            done.countDown()
        }
        done.await(1, TimeUnit.SECONDS)
        thread.quitSafely()
    }
}
