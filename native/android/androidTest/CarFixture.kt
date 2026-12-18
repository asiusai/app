package ai.asius.app.car

import ai.asius.app.core.*
import kotlinx.coroutines.cancelChildren
import org.json.JSONArray
import org.json.JSONObject

/** Simulated car scenes for screenshots. Test APK only: it freezes the car view model and never sends device commands. */
internal object CarFixture {
    val SCENES = setOf("guidance", "home", "preview", "warning", "error", "disconnected")
    /** Free map area that Android Auto reports on its 720p Desktop Head Unit while guiding: right of its cards, with a 16 dp gutter. The surface is 1190 x 700 at 160 dpi. */
    val DHU_FREE_AREA = android.graphics.Rect(662, 16, 1174, 684)
    private fun field(name: String) = CarController::class.java.getDeclaredField(name).apply { isAccessible = true }

    /** Stop live updates to the car view model. The native device session stays connected. Call on the main thread. */
    fun freeze(controller: CarController) {
        @Suppress("UNCHECKED_CAST")
        (field("unsubscribe").get(controller) as? (() -> Unit))?.invoke()
        field("unsubscribe").set(controller, null)
        controller.scope.coroutineContext.cancelChildren()
    }

    /** Show one scene. Call on the main thread, about twice a second, so the state stays fresh. */
    fun show(controller: CarController, scene: String) {
        // The demo drive in Tartu at 20 s, where the camera views show it, guided to Tartu Town Hall Square.
        val event = JSONObject("""{"payload":{"params":{"IsMetric":true,"NavDestination":{"latitude":58.3804,"longitude":26.7224}},"version":{"version":"1.0.0","branch":"master"},"services":{"deviceState":{"started":true,"somPowerDrawW":8.7,"cpuTempC":[49.0]},"peripheralState":{"voltage":13800},"gpsLocation":{"hasFix":true,"latitude":58.3654046,"longitude":26.7404969,"speed":11.01,"bearingDeg":3.3},"navInstruction":{"maneuverPrimaryText":"Munga","maneuverSecondaryText":"Tartu Town Hall Square","maneuverType":"turn","maneuverModifier":"left","maneuverDistance":2272.229,"distanceRemaining":2589.041,"timeRemaining":467.85}}}}""")
        event.put("receivedAt", System.currentTimeMillis())
        event.getJSONObject("payload").getJSONObject("params").put("LongitudinalPersonality", 1)
        val services = event.getJSONObject("payload").getJSONObject("services")
        services.getJSONObject("gpsLocation").put("unixTimestampMillis", System.currentTimeMillis())
        services.put("carState", JSONObject().put("canValid", true).put("vEgo", 11.0).put("vEgoCluster", 11.4).put("vCruiseCluster", 50.0))
        services.put("selfdriveState", JSONObject().put("enabled", true))
        services.put("driverMonitoringState", JSONObject().put("activePolicy", "vision").put("isRHD", false).put("alertLevel", if (scene == "warning") "two" else "none")
            .put("visionPolicyState", JSONObject().put("faceDetected", true).put("pose", JSONObject().put("pitch", -0.05).put("yaw", 0.12))))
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
        check(scene in setOf("disconnected", "home", "preview") || (navigation.position != null && navigation.instruction != null && device.speed == 41))
        val coordinates = JSONArray(AutoRoute.COORDINATES)
        val route = if (scene == "home") emptyList() else (0 until coordinates.length()).map {
            val point = coordinates.getJSONArray(it); NavPoint(point.getDouble(1), point.getDouble(0))
        }
        // Mapbox's speed limits and steps for the route. The guidance turn (left onto Munga, 2272 m ahead) matches the second step.
        val limits = JSONArray(AutoRoute.MAXSPEED)
        val steps = JSONArray(AutoRoute.STEPS)
        val preview = JSONObject().put("distance", AutoRoute.DISTANCE).put("duration", AutoRoute.DURATION)
            .put("legs", JSONArray().put(JSONObject().put("annotation", JSONObject().put("maxspeed", limits)).put("steps", steps)))
        // Keep the same objects while nothing changes, as the live controller does.
        val previous = field("route").get(controller) as List<*>
        val unchanged = previous.size == route.size && (route.isEmpty() || previous.firstOrNull() == route.first())
        field("state").set(controller, navigation)
        field("device").set(controller, device)
        field("destinationName").set(controller, "Tartu Town Hall Square")
        if (!unchanged) {
            field("preview").set(controller, preview)
            field("route").set(controller, route)
        }
        CarController::class.java.getDeclaredMethod("changed").apply { isAccessible = true }.invoke(controller)
    }

    /** A still image as a BT.601 limited-range I420 frame, as a camera encoder sends it. Loads WebRTC's native library first. */
    fun i420(context: android.content.Context, bitmap: android.graphics.Bitmap): org.webrtc.JavaI420Buffer {
        org.webrtc.PeerConnectionFactory.initialize(org.webrtc.PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        val width = bitmap.width and 1.inv(); val height = bitmap.height and 1.inv()
        val pixels = IntArray(width * height).also { bitmap.getPixels(it, 0, width, 0, 0, width, height) }
        val buffer = org.webrtc.JavaI420Buffer.allocate(width, height)
        val y = buffer.dataY; val u = buffer.dataU; val v = buffer.dataV
        for (row in 0 until height) for (column in 0 until width) {
            val pixel = pixels[row * width + column]
            val r = (pixel shr 16) and 0xff; val g = (pixel shr 8) and 0xff; val b = pixel and 0xff
            y.put(row * buffer.strideY + column, ((66 * r + 129 * g + 25 * b + 128 shr 8) + 16).toByte())
            if (row % 2 == 0 && column % 2 == 0) {
                val index = row / 2 * buffer.strideU + column / 2
                u.put(index, ((-38 * r - 74 * g + 112 * b + 128 shr 8) + 128).toByte())
                v.put(index, ((112 * r - 94 * g - 18 * b + 128 shr 8) + 128).toByte())
            }
        }
        return buffer
    }

    /** Send [count] copies of a still frame through the stream's own sink, as decoded WebRTC frames arrive. */
    fun play(video: CarLiveVideo, buffer: org.webrtc.JavaI420Buffer, count: Int = 15) {
        val forward = CarLiveVideo::class.java.getDeclaredField("forward").apply { isAccessible = true }.get(video) as org.webrtc.VideoSink
        repeat(count) {
            buffer.retain()
            val frame = org.webrtc.VideoFrame(buffer, 0, System.nanoTime())
            forward.onFrame(frame); frame.release()
            Thread.sleep(150)
        }
    }

    /** A calibrated, engaged inCarState with straight lanes, as the stream's telemetry sends it, for overlay renders. */
    fun laneState(): JSONObject {
        // The model's frame has z down: lanes and edges lie on the road, 1.22 m below the camera; the path is drawn with that height.
        fun path(y: Double, z: Double = 1.22) = JSONObject().put("x", JSONArray((0..32).map { it * 3.0 })).put("y", JSONArray((0..32).map { y })).put("z", JSONArray((0..32).map { z }))
        return JSONObject().put("camera", "road").put("services", JSONObject()
            .put("deviceState", JSONObject().put("started", true).put("deviceType", "v0"))
            .put("selfdriveState", JSONObject().put("enabled", true).put("state", "enabled"))
            .put("narrowRoadCameraState", JSONObject().put("sensor", "os04c10")).put("wideRoadCameraState", JSONObject().put("sensor", "os04c10"))
            .put("extrinsicsCalibration", JSONObject().put("calStatus", "calibrated").put("rpyCalib", JSONArray(listOf(0.0, 0.02, 0.0)))
                .put("wideFromDeviceEuler", JSONArray(listOf(0.0, 0.0, 0.0))).put("height", JSONArray(listOf(1.22))))
            .put("modelV2", JSONObject().put("position", path(0.0, 0.0)).put("laneLines", JSONArray(listOf(path(-5.4), path(-1.8), path(1.8), path(5.4))))
                .put("laneLineProbs", JSONArray(listOf(0.2, 0.9, 0.9, 0.2))).put("roadEdges", JSONArray(listOf(path(-7.2), path(7.2)))).put("roadEdgeStds", JSONArray(listOf(0.4, 0.4)))))
    }

    /** Set the stream's latest telemetry, as an answer on its data channel does. */
    fun setState(video: CarLiveVideo, state: JSONObject?) {
        CarLiveVideo::class.java.getDeclaredField("state").apply { isAccessible = true }.set(video, state)
    }
}
