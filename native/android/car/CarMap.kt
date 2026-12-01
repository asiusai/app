package ai.asius.app.car

import ai.asius.app.core.NavPoint
import ai.asius.app.core.CarCameraUpdates
import android.animation.ValueAnimator
import android.graphics.*
import android.os.SystemClock
import android.view.Surface
import androidx.car.app.CarContext
import androidx.car.app.SurfaceCallback
import androidx.car.app.SurfaceContainer
import com.mapbox.bindgen.Value
import com.mapbox.geojson.Point
import com.mapbox.maps.*
import com.mapbox.maps.plugin.animation.*
import com.mapbox.maps.renderer.widget.BitmapWidget
import com.mapbox.maps.renderer.widget.WidgetPosition
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.*

/** Native Standard renderer on the host surface. Car templates still own search and guidance. */
@OptIn(MapboxExperimental::class)
class CarMap(private val controller: CarController, private val context: CarContext, private val cluster: Boolean = false) : SurfaceCallback {
    private var surface: Surface? = null
    private var renderer: MapSurface? = null
    private var width = 0
    private var height = 0
    private var density = 1f
    private var visible = Rect()
    private var following = true
    private var followTask: Job? = null
    private var lastPosition: NavPoint? = null
    private var displayedPosition: NavPoint? = null
    private var positionAnimation: ValueAnimator? = null
    private var lastPeer = ""
    private var routeKey = ""
    private val cameraUpdates = CarCameraUpdates()
    private var cameraInitialized = false
    private var night: Boolean? = null
    private var ready = false
    private var released = false
    private var hud: BitmapWidget? = null
    private var hudKey = ""
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    override fun onSurfaceAvailable(container: SurfaceContainer) {
        if (released) return
        destroySurface()
        surface = container.surface; width = container.width; height = container.height
        density = container.dpi / 160f
        val target = surface?.takeIf { it.isValid } ?: return
        CarMapResources.install(context)
        val options = MapInitOptions.getDefaultMapOptions(context).toBuilder()
            .contextMode(ContextMode.SHARED).pixelRatio(density).build()
        val position = controller.state.position ?: lastPosition?.takeIf { lastPeer == controller.peer } ?: controller.state.lastKnownPosition
        val initialCamera = CameraOptions.Builder().zoom(if (position == null) 1.0 else 16.8).pitch(if (position == null) 0.0 else 50.0)
            .apply { position?.let { center(Point.fromLngLat(it.longitude, it.latitude)); bearing(it.heading ?: 0.0) } }.build()
        val mapSurface = MapSurface(context, target, MapInitOptions(context, mapOptions = options, cameraOptions = initialCamera, styleUri = null))
        renderer = mapSurface
        mapSurface.surfaceCreated(); mapSurface.surfaceChanged(width, height); mapSurface.onStart()
        mapSurface.mapboxMap.loadStyle(Style.STANDARD) { style ->
            if (renderer !== mapSurface || released) return@loadStyle
            style.setStyleImportConfigProperty("basemap", "showPointOfInterestLabels", Value(false))
            style.setStyleImportConfigProperty("basemap", "showTransitLabels", Value(false))
            style.setStyleImportConfigProperty("basemap", "show3dFacades", Value(true))
            style.addStyleSource("asius-route", value("""{"type":"geojson","data":{"type":"FeatureCollection","features":[]}}"""))
            style.addStyleLayer(value("""{"id":"asius-route-halo","type":"line","source":"asius-route","slot":"middle","layout":{"line-cap":"round","line-join":"round"},"paint":{"line-color":"#eef7ff","line-width":10,"line-emissive-strength":1}}"""), null)
            style.addStyleLayer(value("""{"id":"asius-route-line","type":"line","source":"asius-route","slot":"middle","layout":{"line-cap":"round","line-join":"round"},"paint":{"line-color":"#3084ff","line-width":6,"line-emissive-strength":1}}"""), null)
            style.addImage("asius-arrow", arrowBitmap())
            style.addImage("asius-last-position", lastPositionBitmap())
            style.addStyleSource("asius-position", value("""{"type":"geojson","data":{"type":"FeatureCollection","features":[]}}"""))
            style.addStyleLayer(value("""{"id":"asius-position","type":"symbol","source":"asius-position","layout":{"icon-image":["case",["get","stale"],"asius-last-position","asius-arrow"],"icon-size":0.65,"icon-allow-overlap":true,"icon-ignore-placement":true,"icon-rotation-alignment":"map","icon-pitch-alignment":"viewport","icon-rotate":["get","heading"]},"paint":{"icon-emissive-strength":1}}"""), null)
            ready = true; draw()
        }
    }
    override fun onSurfaceDestroyed(container: SurfaceContainer) { destroySurface() }
    override fun onVisibleAreaChanged(area: Rect) { visible = Rect(area); cameraUpdates.invalidate(); draw() }
    override fun onStableAreaChanged(area: Rect) { visible = Rect(area); cameraUpdates.invalidate(); draw() }
    fun follow() { followTask?.cancel(); following = true; cameraUpdates.reset(); draw() }
    private fun pauseFollowing() {
        following = false; followTask?.cancel()
        cameraUpdates.reset()
        followTask = controller.scope.launch { delay(5000); follow() }
    }
    override fun onScroll(distanceX: Float, distanceY: Float) {
        if (cluster) return
        pauseFollowing()
        renderer?.mapboxMap?.moveBy(ScreenCoordinate(-distanceX.toDouble(), -distanceY.toDouble()), MapAnimationOptions.Builder().duration(0).build())
    }
    override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
        if (cluster || !scaleFactor.isFinite() || scaleFactor <= 0) return
        pauseFollowing()
        renderer?.mapboxMap?.scaleBy(scaleFactor.toDouble(), ScreenCoordinate(if (focusX < 0) width / 2.0 else focusX.toDouble(), if (focusY < 0) height / 2.0 else focusY.toDouble()), MapAnimationOptions.Builder().duration(0).build())
    }
    fun draw() {
        val map = renderer?.mapboxMap ?: return
        if (!ready || released) return
        if (lastPeer != controller.peer) {
            lastPeer = controller.peer; lastPosition = null; displayedPosition = null
            map.setStyleSourceProperty("asius-position", "data", value("""{"type":"FeatureCollection","features":[]}"""))
            positionAnimation?.cancel(); followTask?.cancel(); following = true; cameraUpdates.reset()
        }
        if (night != context.isDarkMode) {
            night = context.isDarkMode
            map.setStyleImportConfigProperty("basemap", "lightPreset", Value(if (night == true) "night" else "day"))
        }
        val current = controller.state.position
        val previous = lastPosition
        lastPosition = current ?: lastPosition ?: controller.state.lastKnownPosition
        val position = current ?: lastPosition
        val route = controller.route
        val nextRoute = route.joinToString(";") { "${it.longitude},${it.latitude}" }
        if (nextRoute != routeKey) {
            routeKey = nextRoute
            val data = if (route.size < 2) """{"type":"FeatureCollection","features":[]}""" else JSONObject()
                .put("type", "Feature").put("properties", JSONObject())
                .put("geometry", JSONObject().put("type", "LineString").put("coordinates", JSONArray(route.map { JSONArray(listOf(it.longitude, it.latitude)) }))).toString()
            map.setStyleSourceProperty("asius-route", "data", value(data))
        }
        if (current == null && position != null) {
            positionAnimation?.cancel(); displayedPosition = position; updatePosition(position)
        } else if (position != null && (position != previous || displayedPosition == null)) animatePosition(position)
        else displayedPosition?.let { updatePosition(it) }
        if (following && position != null) {
            val area = if (visible.isEmpty) Rect(0, 0, width, height) else visible
            val navigating = controller.state.instruction != null
            val preview = controller.state.destination != null && !controller.state.started && route.size > 1
            val key = "$position:$area:$navigating:$preview:${if (preview) routeKey else ""}"
            // Frequent telemetry must not cancel the return from a distant zoom.
            val duration = cameraUpdates.next(key, SystemClock.uptimeMillis(), cameraInitialized)
            if (duration != null) {
                val insets = EdgeInsets(area.top.toDouble() + if (navigating) area.height() * 0.28 else 0.0, area.left.toDouble(), (height - area.bottom).toDouble(), (width - area.right).toDouble())
                val camera = if (preview) map.cameraForCoordinates(route.map { Point.fromLngLat(it.longitude, it.latitude) }, CameraOptions.Builder().bearing(0.0).pitch(0.0).build(), EdgeInsets(64.0, 64.0, 64.0, 64.0), 16.5, null)
                else CameraOptions.Builder().center(Point.fromLngLat(position.longitude, position.latitude)).bearing(position.heading ?: 0.0)
                    .zoom(if (navigating) 16.8 else 16.2).pitch(if (navigating) 50.0 else 40.0).padding(insets).build()
                if (!cameraInitialized) { map.setCamera(camera); cameraInitialized = true }
                else map.easeTo(camera, MapAnimationOptions.Builder().duration(duration).build())
            }
        }
        if (!cluster) updateHud(current == null)
    }
    private fun animatePosition(target: NavPoint) {
        positionAnimation?.cancel()
        val start = displayedPosition
        if (start == null || abs(start.latitude - target.latitude) + abs(start.longitude - target.longitude) > 0.01) {
            displayedPosition = target; updatePosition(target); return
        }
        val heading = start.heading ?: target.heading ?: 0.0
        val turn = ((target.heading ?: heading) - heading + 540.0) % 360.0 - 180.0
        positionAnimation = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 850
            addUpdateListener {
                val fraction = (it.animatedValue as Float).toDouble()
                displayedPosition = NavPoint(start.latitude + (target.latitude - start.latitude) * fraction, start.longitude + (target.longitude - start.longitude) * fraction, heading + turn * fraction)
                displayedPosition?.let(::updatePosition)
            }
            start()
        }
    }
    private fun updatePosition(position: NavPoint) {
        if (!ready) return
        val data = JSONObject().put("type", "Feature")
            .put("properties", JSONObject().put("heading", position.heading ?: 0.0).put("stale", controller.state.position == null))
            .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray(listOf(position.longitude, position.latitude))))
        renderer?.mapboxMap?.setStyleSourceProperty("asius-position", "data", value(data.toString()))
    }
    private fun updateHud(stale: Boolean) {
        val key = "${controller.device.speed}:${controller.device.cruise}:${controller.device.metric}:${controller.busy}:$stale:${lastPosition != null}:$width:$height:$density:$visible"
        if (key == hudKey) return
        hudKey = key
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawControls(canvas)
        if (stale) {
            canvas.save(); canvas.scale(density, density)
            val area = if (visible.isEmpty) Rect(0, 0, width, height) else visible
            val label = if (lastPosition == null) "Waiting for GPS" else "Last device position"
            val x = area.exactCenterX() / density
            val y = area.top / density + 112f
            paint.textSize = 18f; paint.textAlign = Paint.Align.CENTER; paint.color = Color.rgb(28, 30, 34)
            val halfWidth = paint.measureText(label) / 2 + 12f
            canvas.drawRoundRect(RectF(x - halfWidth, y - 25f, x + halfWidth, y + 9f), 12f, 12f, paint)
            paint.color = Color.WHITE; canvas.drawText(label, x, y, paint)
            canvas.restore()
        }
        val current = hud
        if (current == null) {
            hud = BitmapWidget(bitmap, WidgetPosition.Builder().setHorizontalAlignment(WidgetPosition.Horizontal.LEFT).setVerticalAlignment(WidgetPosition.Vertical.TOP).build())
            renderer?.addWidget(hud!!)
        } else current.updateBitmap(bitmap)
    }
    private fun lastPositionBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(80, 80, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        paint.style = Paint.Style.FILL; paint.color = Color.WHITE
        canvas.drawCircle(40f, 40f, 19f, paint)
        paint.color = Color.rgb(142, 142, 147)
        canvas.drawCircle(40f, 40f, 15f, paint)
        return bitmap
    }
    private fun arrowBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(80, 80, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val arrow = Path().apply { moveTo(40f, 7f); lineTo(65f, 67f); lineTo(40f, 54f); lineTo(15f, 67f); close() }
        paint.style = Paint.Style.STROKE; paint.strokeJoin = Paint.Join.ROUND; paint.strokeWidth = 7f; paint.color = Color.WHITE
        canvas.drawPath(arrow, paint); paint.style = Paint.Style.FILL; paint.color = Color.rgb(48,132,255); canvas.drawPath(arrow, paint)
        return bitmap
    }
    private fun value(json: String) = Value.fromJson(json).value!!
    private fun drawControls(canvas: Canvas) {
        val x = width / density - 48f
        val y = height / density - 48f
        canvas.save(); canvas.scale(density, density)
        drawSpeed(canvas, x, y)
        canvas.restore()
    }
    private fun drawSpeed(canvas: Canvas, x: Float, y: Float) {
        val device = controller.device
        val speed = device.speed ?: return
        paint.color = Color.rgb(28, 30, 34); paint.style = Paint.Style.FILL
        canvas.drawCircle(x, y, 32f, paint)
        paint.textAlign = Paint.Align.CENTER; paint.typeface = Typeface.create("sans-serif", Typeface.BOLD)
        paint.color = Color.WHITE; paint.textSize = 28f
        canvas.drawText(speed.toString(), x, y + 5, paint)
        paint.typeface = Typeface.DEFAULT; paint.textSize = 11f; paint.color = Color.LTGRAY
        canvas.drawText(if (device.metric != false) "km/h" else "mph", x, y + 20, paint)
        device.cruise?.let { cruise ->
            val cruiseX = x - 30f; val cruiseY = y - 34f
            paint.color = Color.rgb(28, 30, 34); canvas.drawCircle(cruiseX, cruiseY, 22f, paint)
            paint.color = Color.rgb(100, 179, 255); paint.style = Paint.Style.STROKE; paint.strokeWidth = 3f
            canvas.drawCircle(cruiseX, cruiseY, 20.5f, paint)
            paint.style = Paint.Style.FILL; paint.typeface = Typeface.create("sans-serif", Typeface.BOLD)
            paint.textSize = 20f; canvas.drawText(cruise.toString(), cruiseX, cruiseY + 7f, paint)
        }
        paint.typeface = Typeface.DEFAULT
    }
    private fun destroySurface() {
        ready = false; positionAnimation?.cancel()
        renderer?.apply { onStop(); surfaceDestroyed(); onDestroy() }; renderer = null
        surface?.release(); surface = null; hud = null; hudKey = ""; routeKey = ""; cameraUpdates.reset(); cameraInitialized = false; night = null
    }
    fun close() { released = true; followTask?.cancel(); destroySurface() }
}
