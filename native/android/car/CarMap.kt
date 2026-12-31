package ai.asius.app.car

import ai.asius.app.core.NavPoint
import ai.asius.app.core.CarCameraUpdates
import ai.asius.app.core.CarRoute
import ai.asius.app.core.CarModelOverlay
import ai.asius.app.core.CarTheme
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.*
import android.os.Parcel
import android.os.SystemClock
import android.view.Surface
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

/** The app's Home map on the host surface: same map style, route, markers, and driving display. Car templates still own search and guidance. */
@OptIn(MapboxExperimental::class)
class CarMap(
    private val controller: CarController,
    private val context: Context,
    private val cluster: Boolean = false,
    initialDarkMode: Boolean = isNight(context),
) : SurfaceCallback {
    private var darkMode = initialDarkMode
    private var surface: Surface? = null
    private var renderer: MapSurface? = null
    private var width = 0
    private var height = 0
    private var density = 1f
    private var visible = Rect()
    private var stable = Rect()
    private var following = true
    private var followTask: Job? = null
    private var lastPosition: NavPoint? = null
    private var displayedPosition: NavPoint? = null
    private var positionAnimation: ValueAnimator? = null
    private var lastPeer = ""
    private var routePoints: List<NavPoint>? = null
    private var routePreview: JSONObject? = null
    private var route: CarRoute? = null
    private var routeProgress = -1.0
    private var destinationKey = ""
    private val cameraUpdates = CarCameraUpdates()
    private var cameraInitialized = false
    private var styleUri: String? = null
    private var video: CarLiveVideo? = null
    private var modelState: org.json.JSONObject? = null
    private var modelCamera = -1
    private var previewCoordinates: List<NavPoint>? = null
    private var previewPoints: List<Point> = emptyList()
    private var zoomOffset = 0.0
    private var videoRenderer: CarVideoRenderer? = null
    private var ready = false
    private var released = false
    private var hud: BitmapWidget? = null
    private var hudKey = ""
    private val hudPainter by lazy { CarHud(context) }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    override fun onSurfaceAvailable(container: SurfaceContainer) {
        if (released) return
        destroySurface()
        surface = container.surface; width = container.width; height = container.height
        if (width <= 0 || height <= 0 || container.dpi <= 0) return
        density = container.dpi / 160f
        val target = surface?.takeIf { it.isValid } ?: return
        if (video != null) startVideo(target) else createMap(target)
    }
    private fun createMap(target: Surface) {
        CarMapResources.install(context)
        val options = MapInitOptions.getDefaultMapOptions(context).toBuilder()
            .contextMode(ContextMode.SHARED).pixelRatio(density).build()
        val position = controller.state.position ?: lastPosition?.takeIf { lastPeer == controller.peer } ?: controller.state.lastKnownPosition
        val initialCamera = CameraOptions.Builder().zoom(if (position == null) 1.0 else 16.0).pitch(0.0)
            .apply { position?.let { center(Point.fromLngLat(it.longitude, it.latitude)); bearing(it.heading ?: 0.0) } }.build()
        val mapSurface = MapSurface(context, cloneSurface(target), MapInitOptions(context, mapOptions = options, cameraOptions = initialCamera, styleUri = null))
        renderer = mapSurface
        mapSurface.surfaceCreated(); mapSurface.surfaceChanged(width, height); mapSurface.onStart()
        loadStyle(mapSurface)
    }
    /** Give Mapbox its own Surface handle to the same BufferQueue so destroying MapSurface never releases the host's Surface. */
    private fun cloneSurface(source: Surface): Surface {
        val parcel = Parcel.obtain()
        return try {
            source.writeToParcel(parcel, 0)
            parcel.setDataPosition(0)
            Surface.CREATOR.createFromParcel(parcel)
        } finally {
            parcel.recycle()
        }
    }
    /** Respond to Android Auto day/night mode changes on the map style and HUD. */
    fun setDarkMode(dark: Boolean) {
        if (dark == darkMode) return
        darkMode = dark
        hudKey = ""
        val mapSurface = renderer
        if (mapSurface != null && video == null) {
            loadStyle(mapSurface)
        } else {
            draw()
        }
    }
    /** Follow Android Auto's day/night mode with the app's light (streets-v12) and dark (dark-v11) Mapbox styles. */
    private fun loadStyle(mapSurface: MapSurface) {
        val uri = CarTheme.mapStyle(darkMode)
        styleUri = uri; ready = false
        routePoints = null; routePreview = null; routeProgress = -1.0; destinationKey = ""
        previewCoordinates = null; previewPoints = emptyList()
        mapSurface.mapboxMap.loadStyle(uri) { style ->
            if (renderer !== mapSurface || released || styleUri != uri) return@loadStyle
            // These styles default to the globe, and Mapbox cannot fit a route preview on the globe.
            style.setStyleProjection(value("""{"name":"mercator"}"""))
            // As on Home: the whole route dark, the part ahead of the car blue.
            style.addStyleSource("asius-route", value("""{"type":"geojson","lineMetrics":true,"data":$EMPTY}"""))
            style.addStyleLayer(value("""{"id":"asius-route","type":"line","source":"asius-route","layout":{"line-cap":"round","line-join":"round"},"paint":{"line-color":"#293f66","line-width":10}}"""), null)
            style.addStyleLayer(value("""{"id":"asius-route-ahead","type":"line","source":"asius-route","layout":{"line-cap":"round","line-join":"round"},"paint":{"line-color":"#4e9eff","line-width":6}}"""), null)
            style.addImage("asius-arrow", arrowBitmap())
            style.addImage("asius-dot", dotBitmap(Color.rgb(54, 140, 255)))
            style.addImage("asius-last-position", dotBitmap(Color.rgb(142, 142, 147)))
            style.addImage("asius-destination", destinationBitmap())
            style.addStyleSource("asius-destination", value("""{"type":"geojson","data":$EMPTY}"""))
            style.addStyleLayer(value("""{"id":"asius-destination","type":"symbol","source":"asius-destination","layout":{"icon-image":"asius-destination","icon-size":0.65,"icon-allow-overlap":true,"icon-ignore-placement":true}}"""), null)
            style.addStyleSource("asius-position", value("""{"type":"geojson","data":$EMPTY}"""))
            style.addStyleLayer(value("""{"id":"asius-position","type":"symbol","source":"asius-position","layout":{"icon-image":["case",["get","stale"],"asius-last-position",["get","directed"],"asius-arrow","asius-dot"],"icon-size":0.65,"icon-allow-overlap":true,"icon-ignore-placement":true,"icon-rotation-alignment":"map","icon-pitch-alignment":"map","icon-rotate":["get","heading"]}}"""), null)
            ready = true; hudKey = ""; draw()
        }
    }
    override fun onSurfaceDestroyed(container: SurfaceContainer) { destroySurface() }
    override fun onVisibleAreaChanged(area: Rect) { visible = Rect(area); cameraUpdates.invalidate(); draw() }
    /** The driving display uses the stable area, so it does not jump while host cards animate. */
    override fun onStableAreaChanged(area: Rect) { stable = Rect(area); draw() }
    fun follow() { followTask?.cancel(); following = true; cameraUpdates.reset(); draw() }
    /** The + and - buttons. While following, the map keeps following at the new zoom. */
    fun zoom(step: Int) {
        if (video != null) return
        val map = renderer?.mapboxMap ?: return
        if (following) { zoomOffset = (zoomOffset + step).coerceIn(-5.0, 3.0); cameraUpdates.invalidate(); draw() }
        else map.easeTo(CameraOptions.Builder().zoom((map.cameraState.zoom + step).coerceIn(3.0, 19.0)).build(), MapAnimationOptions.Builder().duration(300).build())
    }
    private fun pauseFollowing() {
        following = false; followTask?.cancel()
        cameraUpdates.reset()
        followTask = controller.scope.launch { delay(5000); follow() }
    }
    override fun onScroll(distanceX: Float, distanceY: Float) {
        if (cluster || video != null) return
        pauseFollowing()
        renderer?.mapboxMap?.moveBy(ScreenCoordinate(-distanceX.toDouble(), -distanceY.toDouble()), MapAnimationOptions.Builder().duration(0).build())
    }
    override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
        if (cluster || video != null || !scaleFactor.isFinite() || scaleFactor <= 0) return
        pauseFollowing()
        renderer?.mapboxMap?.scaleBy(scaleFactor.toDouble(), ScreenCoordinate(if (focusX < 0) width / 2.0 else focusX.toDouble(), if (focusY < 0) height / 2.0 else focusY.toDouble()), MapAnimationOptions.Builder().duration(0).build())
    }
    fun draw() {
        if (released) return
        if (video != null) {
            // The speed limit still comes from the route while the camera shows.
            if (controller.route !== routePoints || controller.preview !== routePreview) {
                routePoints = controller.route; routePreview = controller.preview; route = CarRoute(controller.route, controller.preview)
            }
            if (videoRenderer != null && !cluster) { updateHud(false); updateModel() }
            return
        }
        val mapSurface = renderer ?: return
        val map = mapSurface.mapboxMap
        if (released) return
        if (!ready) return
        if (lastPeer != controller.peer) {
            lastPeer = controller.peer; lastPosition = null; displayedPosition = null
            map.setStyleSourceProperty("asius-position", "data", value(EMPTY))
            positionAnimation?.cancel(); followTask?.cancel(); following = true; cameraUpdates.reset()
        }
        val current = controller.state.position
        val previous = lastPosition
        lastPosition = current ?: lastPosition ?: controller.state.lastKnownPosition
        val position = current ?: lastPosition
        val route = controller.route
        if (route !== routePoints || controller.preview !== routePreview) {
            if (route !== routePoints) {
                val data = if (route.size < 2) EMPTY else JSONObject()
                    .put("type", "Feature").put("properties", JSONObject())
                    .put("geometry", JSONObject().put("type", "LineString").put("coordinates", JSONArray(route.map { JSONArray(listOf(it.longitude, it.latitude)) }))).toString()
                map.setStyleSourceProperty("asius-route", "data", value(data))
            }
            routePoints = route; routePreview = controller.preview
            this.route = CarRoute(route, controller.preview); routeProgress = -1.0
        }
        val destination = controller.state.destination
        val nextDestination = destination?.let { "${it.longitude},${it.latitude}" }.orEmpty()
        if (nextDestination != destinationKey) {
            destinationKey = nextDestination
            map.setStyleSourceProperty("asius-destination", "data", value(if (destination == null) EMPTY else point(destination, JSONObject()).toString()))
        }
        if (current == null && position != null) {
            positionAnimation?.cancel(); displayedPosition = position; updatePosition(position)
        } else if (position != null && (position != previous || displayedPosition == null)) animatePosition(position)
        else displayedPosition?.let { updatePosition(it) }
        if (following && position != null) {
            val area = if (visible.isEmpty) Rect(0, 0, width, height) else visible
            val navigating = controller.state.instruction != null
            val preview = controller.state.destination != null && !controller.state.started && route.size > 1
            val key = "$position:$area:$navigating:$preview:${if (preview) System.identityHashCode(route) else 0}"
            // Frequent telemetry must not cancel the return from a distant zoom.
            val duration = cameraUpdates.next(key, SystemClock.uptimeMillis(), cameraInitialized)
            if (duration != null) {
                val move = { camera: CameraOptions ->
                    if (!cameraInitialized) { map.setCamera(camera); cameraInitialized = true }
                    else map.easeTo(camera, MapAnimationOptions.Builder().duration(duration).build())
                }
                val left = area.left.toDouble(); val right = (width - area.right).toDouble(); val bottom = (height - area.bottom).toDouble()
                // The whole route in the visible area. The callback waits until the map knows its size.
                // Mapbox adds the camera padding to the fit padding, so the follow padding must not stay.
                if (preview) map.cameraForCoordinates(mapPoints(route), CameraOptions.Builder().bearing(0.0).pitch(0.0).padding(EdgeInsets(0.0, 0.0, 0.0, 0.0)).build(),
                    EdgeInsets(area.top + 48.0, left + 48.0, bottom + 48.0, right + 48.0), 16.5, null) { camera -> if (renderer === mapSurface && following) move(camera) }
                // As in Google Maps: the car in the middle of the free map right of the host's cards, and while guiding, low in it to show more road ahead.
                else move(CameraOptions.Builder().center(Point.fromLngLat(position.longitude, position.latitude)).bearing(position.heading ?: 0.0)
                    .zoom((if (navigating) 16.5 else 16.0) + zoomOffset).pitch(0.0).padding(EdgeInsets(area.top + if (navigating) area.height() * 0.36 else 0.0, left, bottom, right)).build())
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
        if (!ready || video != null) return
        val map = renderer?.mapboxMap ?: return
        val heading = position.heading ?: 0.0
        val directed = position.heading != null
        val stale = controller.state.position == null
        val json = """{"type":"Feature","properties":{"heading":$heading,"directed":$directed,"stale":$stale},"geometry":{"type":"Point","coordinates":[${position.longitude},${position.latitude}]}}"""
        map.setStyleSourceProperty("asius-position", "data", value(json))
        // Trim the line at the drawn arrow, not at the next GPS fix.
        val progress = if (controller.state.instruction != null) route?.progress(position) ?: 0.0 else 0.0
        if (abs(progress - routeProgress) >= 1e-7) {
            routeProgress = progress
            map.setStyleLayerProperty("asius-route-ahead", "line-trim-offset", value("[0,${progress.coerceIn(0.0, 1.0)}]"))
        }
    }
    /** Keep Mapbox Point allocations stable across camera-only updates for this route. */
    private fun mapPoints(coordinates: List<NavPoint>): List<Point> {
        if (coordinates !== previewCoordinates) {
            previewCoordinates = coordinates
            previewPoints = coordinates.map { Point.fromLngLat(it.longitude, it.latitude) }
        }
        return previewPoints
    }
    private fun point(position: NavPoint, properties: JSONObject) = JSONObject().put("type", "Feature").put("properties", properties)
        .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray(listOf(position.longitude, position.latitude))))
    /** Lane lines over the road and wide video, as in the app's live view, from the stream's latest inCarState. */
    private fun updateModel() {
        val video = video ?: return; val renderer = videoRenderer ?: return
        val state = video.state
        if (state === modelState && video.camera == modelCamera) return
        val frameWidth = renderer.frameWidth; val frameHeight = renderer.frameHeight
        // Telemetry can come before the first frame: try again on the next draw.
        if (state != null && frameWidth <= 0) return
        modelState = state; modelCamera = video.camera
        val camera = CarLiveVideo.CAMERAS[video.camera]
        val input = if (state == null || frameWidth <= 0 || camera == "driver") null else CarModelOverlay.parse(state, camera == "wideRoad")
        if (input == null) { renderer.drawModel(null); return }
        val (model, calibration, flags) = input
        val overlay = CarModelOverlay.overlay(model, calibration, camera == "wideRoad", frameWidth.toDouble(), frameHeight.toDouble(), overriding = flags.first, showPath = flags.second)
        renderer.drawModel { canvas -> hudPainter.drawModel(canvas, overlay, frameWidth, frameHeight, width, height) }
    }
    private fun updateHud(stale: Boolean) {
        val device = controller.device
        val position = controller.state.position
        val limit = if (position != null && controller.state.instruction != null) route?.speedLimit(position, device.metric != false) else null
        val driver = device.driver?.let { it.copy(rotation = Math.round(it.rotation).toDouble()) }
        val video = video
        val status = if (video != null) video.status else if (!stale) null else if (lastPosition == null) "Waiting for GPS" else "Last device position"
        val state = CarHudState(device.speed, limit, device.tone, driver, status, device.metric != false, darkMode = if (video != null) true else darkMode)
        val area = if (!stable.isEmpty) stable else if (!visible.isEmpty) visible else Rect(0, 0, width, height)
        val key = "$state:$width:$height:$density:$area"
        if (key == hudKey) return
        hudKey = key
        // Keep this bitmap fresh. CarVideoRenderer.setOverlay queues it to the GL thread,
        // which reads it later during texture upload, so mutating a reused bitmap can race.
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        hudPainter.draw(Canvas(bitmap), state, width, height, area, density)
        videoRenderer?.let { it.setOverlay(bitmap); return }
        val current = hud
        if (current == null) {
            hud = BitmapWidget(bitmap, WidgetPosition.Builder().setHorizontalAlignment(WidgetPosition.Horizontal.LEFT).setVerticalAlignment(WidgetPosition.Vertical.TOP).build())
            renderer?.addWidget(hud!!)
        } else current.updateBitmap(bitmap)
    }
    /** The app's position dot: a white ring around blue, or gray for the last known position. */
    private fun dotBitmap(color: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(80, 80, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        paint.style = Paint.Style.FILL; paint.color = Color.WHITE
        paint.setShadowLayer(5f, 0f, 1f, Color.argb(0x66, 0, 0, 0))
        canvas.drawCircle(40f, 40f, 19f, paint)
        paint.clearShadowLayer()
        paint.color = color
        canvas.drawCircle(40f, 40f, 14.5f, paint)
        return bitmap
    }
    private fun destinationBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(48, 48, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        paint.style = Paint.Style.FILL; paint.color = Color.WHITE
        paint.setShadowLayer(4f, 0f, 1f, Color.argb(0x66, 0, 0, 0))
        canvas.drawCircle(24f, 24f, 14f, paint)
        paint.clearShadowLayer()
        paint.color = Color.rgb(0xf9, 0x73, 0x16)
        canvas.drawCircle(24f, 24f, 9.5f, paint)
        return bitmap
    }
    private fun arrowBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(80, 80, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val arrow = Path().apply { moveTo(40f, 7f); lineTo(65f, 67f); lineTo(40f, 54f); lineTo(15f, 67f); close() }
        paint.style = Paint.Style.STROKE; paint.strokeJoin = Paint.Join.ROUND; paint.strokeWidth = 7f; paint.color = Color.WHITE
        paint.setShadowLayer(5f, 0f, 1f, Color.argb(0x66, 0, 0, 0))
        canvas.drawPath(arrow, paint)
        paint.clearShadowLayer()
        paint.style = Paint.Style.FILL; paint.color = Color.rgb(54, 140, 255); canvas.drawPath(arrow, paint)
        return bitmap
    }
    private fun value(json: String) = Value.fromJson(json).value!!
    private fun destroyMap() {
        ready = false; positionAnimation?.cancel(); followTask?.cancel()
        renderer?.apply { camera.cancelAllAnimators(emptyList()); onStop(); surfaceDestroyed(); onDestroy() }; renderer = null
        hud = null; hudKey = ""; routePoints = null; routePreview = null; route = null; routeProgress = -1.0; destinationKey = ""
        previewCoordinates = null; previewPoints = emptyList()
        cameraUpdates.reset(); cameraInitialized = false; styleUri = null
    }
    private fun destroySurface() {
        destroyMap()
        videoRenderer?.release(); videoRenderer = null
        surface?.release(); surface = null
    }
    /** Show the live camera in place of the map, or the map again with null. The caller owns the stream. */
    fun showVideo(next: CarLiveVideo?) {
        if (next === video) return
        video?.sink = null
        video = next; modelState = null; modelCamera = -1
        videoRenderer?.release(); videoRenderer = null
        val target = surface?.takeIf { it.isValid } ?: return
        if (next != null) { destroyMap(); startVideo(target); return }
        createMap(target)
    }
    private fun startVideo(target: Surface) {
        val video = video ?: return
        videoRenderer = CarVideoRenderer(video.egl.eglBaseContext, target, width, height).also { video.sink = it }
        draw()
    }

    fun close() { released = true; followTask?.cancel(); destroySurface() }
    private companion object {
        const val EMPTY = """{"type":"FeatureCollection","features":[]}"""
        fun isNight(context: Context): Boolean =
            (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }
}
