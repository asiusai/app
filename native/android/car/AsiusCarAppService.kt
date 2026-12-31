package ai.asius.app.car

import ai.asius.app.core.CarNavigateIntent
import ai.asius.app.core.NavPoint
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.os.Handler
import android.os.Looper
import androidx.car.app.*
import androidx.car.app.model.*
import androidx.car.app.navigation.NavigationManager
import androidx.car.app.navigation.NavigationManagerCallback
import androidx.car.app.navigation.model.*
import androidx.car.app.validation.HostValidator
import androidx.core.graphics.drawable.IconCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.*
import org.json.JSONObject
import java.util.TimeZone
import java.util.UUID
import kotlin.math.roundToLong

class AsiusCarAppService : CarAppService() {
    override fun createHostValidator(): HostValidator =
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) HostValidator.ALLOW_ALL_HOSTS_VALIDATOR
        else HostValidator.Builder(this).addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample).build()
    override fun onCreateSession(): Session = AsiusCarSession()
    override fun onCreateSession(sessionInfo: SessionInfo): Session = AsiusCarSession(sessionInfo.displayType == SessionInfo.DISPLAY_TYPE_CLUSTER)
}

private class AsiusCarSession(private val cluster: Boolean = false) : Session() {
    private lateinit var controller: CarController
    private lateinit var map: CarMap
    private var notifications: CarNavigationNotifications? = null
    private var navigating = false
    private var hostStopped = false
    private var stoppedDestination = ""
    private val screens = linkedSetOf<ObservedScreen>()
    private var stopObserving: (() -> Unit)? = null
    private var alertKey = ""
    private val alertId = 701
    private val refreshHandler = Handler(Looper.getMainLooper())
    private var refreshPending = false
    private val refresh = Runnable {
        refreshPending = false
        map.draw()
        screens.toList().forEach { it.refresh() }
        if (!cluster) updateGuidance()
    }
    override fun onCreateScreen(intent: Intent): Screen {
        controller = CarController.acquire(carContext)
        map = CarMap(controller, carContext, cluster, carContext.isDarkMode)
        if (!cluster) notifications = CarNavigationNotifications(carContext)
        carContext.getCarService(AppManager::class.java).setSurfaceCallback(map)
        val navigation = carContext.getCarService(NavigationManager::class.java)
        if (!cluster) navigation.setNavigationManagerCallback(object : NavigationManagerCallback {
            override fun onAutoDriveEnabled() {
                controller.startDemo(autoDrive = true)
                carContext.getCarService(ScreenManager::class.java).popToRoot()
            }
            override fun onStopNavigation() {
                hostStopped = true; stoppedDestination = destinationKey(); controller.stopNavigation(); endGuidance()
            }
        })
        stopObserving = controller.observe {
            if (!cluster) updateAlerts()
            // The stream belongs to one device. A new selection or the demo ends it.
            if (live?.peer?.let { it != controller.peer || controller.demoMode } == true) stopVideo()
            if (!refreshPending) {
                refreshPending = true
                refreshHandler.postDelayed(refresh, 250)
            }
        }
        var initialIntent: Intent? = intent
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                // Android Auto can create the session before its host is reachable; the first registration then gets lost.
                // Register again whenever the car shows the app, or the map surface never arrives.
                carContext.getCarService(AppManager::class.java).setSurfaceCallback(map)
                if (!cluster) initialIntent?.let { initialIntent = null; handleIntent(it); updateGuidance(); updateAlerts() }
            }
            override fun onDestroy(owner: LifecycleOwner) {
                stopObserving?.invoke(); refreshHandler.removeCallbacks(refresh); endGuidance(); stopVideo(); map.close(); controller.close(); screens.clear()
                carContext.getCarService(AppManager::class.java).setSurfaceCallback(null)
            }
        })
        return if (cluster) ClusterScreen() else HomeScreen()
    }
    override fun onNewIntent(intent: Intent) { if (!cluster) handleIntent(intent) }
    override fun onCarConfigurationChanged(newConfiguration: Configuration) {
        if (::map.isInitialized) map.setDarkMode(carContext.isDarkMode)
        screens.toList().forEach { it.invalidate() }
    }
    private fun handleIntent(intent: Intent) {
        val target = CarNavigateIntent.parse(intent.action, intent.dataString) ?: return
        // Enter demo simulation automatically when a navigation intent arrives without a paired device.
        if (!controller.initialized) controller.startDemo()
        val manager = carContext.getCarService(ScreenManager::class.java)
        when (target) {
            is CarNavigateIntent.Target.Coordinates -> {
                manager.popToRoot()
                val destination = target.point.json().put("name", target.label).put("address", target.label)
                controller.scope.launch {
                    runCatching {
                        hostStopped = false
                        controller.navigate(destination)
                        map.follow()
                    }
                }
            }
            is CarNavigateIntent.Target.Query -> {
                manager.popToRoot()
                manager.push(SearchScreen(target.query, initialShowMap = true, proximity = target.proximity))
            }
        }
    }
    private fun header(title: String, back: Boolean = false) = Header.Builder().setTitle(title).setStartHeaderAction(if (back) Action.BACK else Action.APP_ICON).build()
    private fun icon(resource: Int, tint: CarColor = CarColor.DEFAULT) = CarIcon.Builder(IconCompat.createWithResource(carContext, resource)).setTint(tint).build()
    private fun distance(meters: Double): Distance = if (controller.state.metric)
        if (meters >= 1000) Distance.create(meters / 1000, Distance.UNIT_KILOMETERS_P1) else Distance.create(meters, Distance.UNIT_METERS)
        else if (meters >= 160.934) Distance.create(meters / 1609.344, Distance.UNIT_MILES_P1) else Distance.create(meters * 3.28084, Distance.UNIT_FEET)
    private fun estimate(instruction: JSONObject, nextStep: Boolean = false): TravelEstimate {
        val remaining = instruction.getDouble("distanceRemaining")
        val meters = if (nextStep) instruction.getDouble("maneuverDistance") else remaining
        val fraction = if (nextStep && remaining > 0) (meters / remaining).coerceIn(0.0, 1.0) else 1.0
        val seconds = (instruction.getDouble("timeRemaining") * fraction).roundToLong()
        return TravelEstimate.Builder(distance(meters), DateTimeWithZone.create(System.currentTimeMillis() + seconds * 1000, TimeZone.getDefault()))
            .setRemainingTimeSeconds(seconds).setRemainingTimeColor(CarColor.GREEN)
            .apply { if (controller.demoMode) setTripText(CarText.create("Demo - simulated navigation")) }.build()
    }
    private fun step(instruction: JSONObject): Step {
        val modifier = instruction.optString("maneuverModifier")
        val maneuverType = instruction.optString("maneuverType")
        val type = when {
            maneuverType == "arrive" -> when (modifier) { "left" -> Maneuver.TYPE_DESTINATION_LEFT; "right" -> Maneuver.TYPE_DESTINATION_RIGHT; else -> Maneuver.TYPE_DESTINATION }
            maneuverType == "depart" -> Maneuver.TYPE_DEPART
            maneuverType.contains("roundabout") || maneuverType.contains("rotary") -> Maneuver.TYPE_ROUNDABOUT_ENTER_CCW
            modifier == "uturn" -> Maneuver.TYPE_U_TURN_LEFT
            maneuverType == "fork" && modifier.contains("left") -> Maneuver.TYPE_FORK_LEFT
            maneuverType == "fork" && modifier.contains("right") -> Maneuver.TYPE_FORK_RIGHT
            maneuverType == "merge" && modifier.contains("left") -> Maneuver.TYPE_MERGE_LEFT
            maneuverType == "merge" && modifier.contains("right") -> Maneuver.TYPE_MERGE_RIGHT
            modifier == "sharp left" -> Maneuver.TYPE_TURN_SHARP_LEFT
            modifier == "sharp right" -> Maneuver.TYPE_TURN_SHARP_RIGHT
            modifier == "slight left" -> Maneuver.TYPE_TURN_SLIGHT_LEFT
            modifier == "slight right" -> Maneuver.TYPE_TURN_SLIGHT_RIGHT
            modifier.contains("left") -> Maneuver.TYPE_TURN_NORMAL_LEFT
            modifier.contains("right") -> Maneuver.TYPE_TURN_NORMAL_RIGHT
            else -> Maneuver.TYPE_STRAIGHT
        }
        return Step.Builder(instruction.optString("maneuverPrimaryText", "Continue").ifEmpty { "Continue" })
            .setManeuver(Maneuver.Builder(type).setIcon(CarManeuverIcon.get(maneuverType, modifier)).build())
            .apply { instruction.optString("maneuverSecondaryText").takeIf { it.isNotBlank() }?.let { setRoad(it) } }.build()
    }
    private fun destinationKey() = "${controller.peer}:${controller.state.destination}"
    private fun updateGuidance() {
        if (controller.state.fresh && destinationKey() != stoppedDestination) hostStopped = false
        val instruction = controller.state.instruction
        if (controller.state.fresh && controller.state.destination == null || hostStopped) { endGuidance(); return }
        val manager = carContext.getCarService(NavigationManager::class.java)
        if (!navigating && controller.state.fresh && controller.state.destination != null) { manager.navigationStarted(); navigating = true }
        if (instruction == null) {
            notifications?.clear()
            if (navigating) manager.updateTrip(Trip.Builder().setLoading(true).build())
            return
        }
        if (!navigating) { manager.navigationStarted(); navigating = true }
        manager.updateTrip(Trip.Builder().addStep(step(instruction), estimate(instruction, nextStep = true))
            .addDestination(Destination.Builder().setName(controller.destinationName).build(), estimate(instruction)).build())
        notifications?.update(instruction, controller.destinationName, controller.state.metric, controller.demoMode)
    }
    private fun endGuidance() {
        notifications?.clear()
        if (navigating) { carContext.getCarService(NavigationManager::class.java).navigationEnded(); navigating = false }
    }
    private fun updateAlerts() {
        val notice = controller.device.notices.firstOrNull { it.urgent }
        val key = notice?.let { "${controller.peer}:${it.id}:${it.title}:${it.error}" }.orEmpty()
        if (key == alertKey) return
        alertKey = key
        val manager = carContext.getCarService(AppManager::class.java)
        if (notice == null) { manager.dismissAlert(alertId); return }
        manager.showAlert(Alert.Builder(alertId, CarText.create(notice.title.take(80)), 10000)
            .setSubtitle(CarText.create(notice.detail.take(160)))
            .setIcon(alertIcon(notice.error))
            .addAction(Action.Builder().setTitle("Dismiss").setOnClickListener { manager.dismissAlert(alertId) }.build()).build())
    }
    /** The app's alert icons: an octagon for errors, a triangle for warnings. */
    private fun alertIcon(error: Boolean) = icon(if (error) ai.asius.app.R.drawable.ic_car_alert_error else ai.asius.app.R.drawable.ic_car_alert, if (error) CarColor.RED else CarColor.YELLOW)
    /** The driving personality's icon and color as in the app; a tap selects the next one: Relaxed, Standard, Aggressive. */
    private fun personalityAction(): Action? {
        val value = controller.personality ?: return null
        val (resource, lightColor, darkColor) = when (value) {
            2 -> Triple(ai.asius.app.R.drawable.ic_car_relaxed, 0xff1e7e5c.toInt(), 0xff75cba9.toInt())
            1 -> Triple(ai.asius.app.R.drawable.ic_car_standard, 0xff1a66cc.toInt(), 0xff86baf5.toInt())
            else -> Triple(ai.asius.app.R.drawable.ic_car_aggressive, 0xffc25e1a.toInt(), 0xfff6a96d.toInt())
        }
        return Action.Builder().setFlags(Action.FLAG_IS_PERSISTENT).setIcon(icon(resource, CarColor.createCustom(lightColor, darkColor)))
            .setEnabled(!controller.busy && controller.state.fresh)
            .setOnClickListener {
                val next = (value + 2) % 3
                val label = when (next) { 2 -> "Relaxed"; 1 -> "Standard"; else -> "Aggressive" }
                CarToast.makeText(carContext, label, CarToast.LENGTH_SHORT).show()
                controller.setPersonality(next)
            }.build()
    }
    private fun mapActions() = ActionStrip.Builder()
        // The host hides PAN on touchscreens, but requires it to forward touch gestures.
        .addAction(Action.PAN).build()
    /** Home's map buttons: zoom in and out like Google Maps; with the camera, Road, Wide, and Cabin, the shown one in the app's blue. */
    private fun homeMapActions() = ActionStrip.Builder().addAction(Action.PAN).apply {
        val video = live
        if (video == null) {
            addAction(Action.Builder().setIcon(icon(ai.asius.app.R.drawable.ic_car_zoom_in)).setOnClickListener { map.zoom(1) }.build())
            addAction(Action.Builder().setIcon(icon(ai.asius.app.R.drawable.ic_car_zoom_out)).setOnClickListener { map.zoom(-1) }.build())
        } else CAMERA_ICONS.forEachIndexed { index, resource ->
            addAction(Action.Builder().setIcon(icon(resource, if (video.camera == index) CarColor.PRIMARY else CarColor.DEFAULT))
                .setOnClickListener { video.selectCamera(index); screens.toList().forEach { it.refresh() } }.build())
        }
    }.build()
    /** Camera shows the device's live video in place of the map; Map returns. A round icon button, like Google Maps' buttons. */
    private fun cameraAction() = if (!ai.asius.app.BuildConfig.CAR_CAMERA || !controller.initialized || controller.demoMode) null else Action.Builder()
        .setFlags(Action.FLAG_IS_PERSISTENT)
        .setIcon(icon(if (live == null) ai.asius.app.R.drawable.ic_car_camera else ai.asius.app.R.drawable.ic_car_map))
        .setOnClickListener { if (live == null) startVideo() else stopVideo() }.build()
    private var live: CarLiveVideo? = null
    private fun startVideo() {
        if (!ai.asius.app.BuildConfig.CAR_CAMERA || live != null) return
        val video = CarLiveVideo(carContext, controller.core, controller.peer) { map.draw() }
        live = video
        map.showVideo(video)
        video.start()
        screens.toList().forEach { it.refresh() }
    }
    private fun stopVideo() {
        val video = live ?: return
        live = null
        map.showVideo(null)
        video.close()
        screens.toList().forEach { it.refresh() }
    }

    private fun phoneSetupAction() = Action.Builder().setTitle("Set up device")
        .setOnClickListener(ParkedOnlyOnClickListener.create {
            screenManager().push(object : Screen(carContext) {
                override fun onGetTemplate(): Template = MessageTemplate.Builder(
                    "Only when safely parked, open Asius on your phone and pair your device."
                ).setHeader(header("Phone setup", true)).build()
            })
        }).build()
    private fun screenManager() = carContext.getCarService(ScreenManager::class.java)
    /** Icons for CarLiveVideo.CAMERAS: Road, Wide, Cabin. */
    private val CAMERA_ICONS = listOf(ai.asius.app.R.drawable.ic_car_cam_road, ai.asius.app.R.drawable.ic_car_cam_wide, ai.asius.app.R.drawable.ic_car_cam_cabin)

    private abstract inner class ObservedScreen : Screen(carContext) {
        private var previousState = ""
        open fun stateKey(): String = "${controller.peer}:${controller.device}:${controller.busy}:${controller.error}"
        fun refresh() {
            val key = stateKey()
            if (key != previousState) { previousState = key; invalidate() }
        }
        init {
            screens.add(this)
            lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) { screens.remove(this@ObservedScreen) }
            })
        }
    }
    private inner class ClusterScreen : ObservedScreen() {
        override fun stateKey() = ""
        override fun onGetTemplate(): Template = NavigationTemplate.Builder().setActionStrip(ActionStrip.Builder().addAction(Action.APP_ICON).build()).build()
    }
    /** Search, driving personality, and Camera or Map: round icon buttons in the host's left column. The demo has Exit demo. */
    private fun homeActions(search: Action) = ActionStrip.Builder().addAction(search)
        .apply {
            personalityAction()?.let { addAction(it) }
            if (controller.demoMode) addAction(Action.Builder().setTitle("Exit demo").setOnClickListener { controller.endDemo() }.build())
            else cameraAction()?.let { addAction(it) }
        }.build()
    private inner class HomeScreen : ObservedScreen() {
        override fun stateKey() = listOf(controller.initialized, controller.label, controller.device.connection,
            controller.device.notices, controller.busy, controller.error,
            controller.state.fresh, controller.state.started, controller.state.destination, controller.state.metric,
            controller.state.instruction, controller.preview?.optDouble("distance"), controller.preview?.optDouble("duration"),
            controller.destinationName, navigating, hostStopped, live != null, live?.camera, controller.personality, controller.demoMode).joinToString("|")
        override fun onGetTemplate(): Template {
            if (!controller.initialized) return MessageTemplate.Builder(
                "No device selected. Try the demo, or set up your device when safely parked."
            ).setHeader(header("Asius"))
                .addAction(Action.Builder().setTitle("Try a demo").setOnClickListener { controller.startDemo() }.build())
                .addAction(phoneSetupAction()).build()
            val search = Action.Builder().setFlags(Action.FLAG_IS_PERSISTENT).setIcon(icon(ai.asius.app.R.drawable.ic_car_search))
                .setOnClickListener { screenManager.push(SearchScreen()) }.build()
            val instruction = if (!hostStopped) controller.state.instruction else null
            if (instruction != null || controller.state.destination != null || navigating) {
                return NavigationTemplate.Builder()
                    .apply {
                        if (instruction != null) {
                            // The next turn ("Then" in the app) when the route's steps match the device's guidance.
                            val next = ai.asius.app.core.CarRoute(emptyList(), controller.preview).nextStep(instruction)
                            setNavigationInfo(RoutingInfo.Builder().setCurrentStep(step(instruction), distance(instruction.getDouble("maneuverDistance")))
                                .apply { next?.let { setNextStep(step(it)) } }.build())
                            setDestinationTravelEstimate(estimate(instruction))
                        } else {
                            setNavigationInfo(if (controller.state.started || !controller.state.fresh) RoutingInfo.Builder().setLoading(true).build() else MessageInfo.Builder(controller.destinationName).build())
                            if (controller.state.fresh && !controller.state.started) controller.preview?.let { preview ->
                                val meters = preview.optDouble("distance"); val seconds = preview.optDouble("duration")
                                if (meters.isFinite() && seconds.isFinite() && meters >= 0 && seconds >= 0) setDestinationTravelEstimate(
                                    estimate(JSONObject().put("distanceRemaining", meters).put("timeRemaining", seconds)))
                            }
                        }
                    }
                    // Round icon buttons only, as in Google Maps, so the host's turn and trip cards sit at the left.
                    // The trip card's X ends the route.
                    .setActionStrip(homeActions(search))
                    .setMapActionStrip(homeMapActions()).build()
            }
            return NavigationTemplate.Builder().setActionStrip(homeActions(search)).setMapActionStrip(homeMapActions())
                .apply { if (controller.demoMode) setNavigationInfo(MessageInfo.Builder("Demo - choose a destination").build()) }.build()
        }
    }
    private inner class SearchScreen(private val initial: String = "", initialShowMap: Boolean = false, private val proximity: NavPoint? = null) : ObservedScreen() {
        override fun stateKey() = ""
        private val searchSession = UUID.randomUUID().toString()
        private var query = initial
        private var task: Job? = null
        private var loading = false
        private var results = emptyList<JSONObject>()
        private var failure = ""
        private var showMap = initialShowMap
        private var generation = 0
        private var selecting = false
        private var seedText: String? = initial.ifBlank { null }
        init {
            if (initial.isNotBlank() || controller.demoMode) search(initial)
            lifecycle.addObserver(object : DefaultLifecycleObserver { override fun onDestroy(owner: LifecycleOwner) { task?.cancel() } })
        }
        private fun search(value: String) {
            if (selecting) return
            val request = ++generation
            val hadContent = results.isNotEmpty() || failure.isNotEmpty() || loading
            query = value; task?.cancel(); results = emptyList(); failure = ""
            if (value.trim().length < 3 && !(controller.demoMode && value.isBlank())) {
                loading = false
                if (hadContent || showMap) invalidate()
                return
            }
            loading = true
            if (showMap) invalidate()
            task = controller.scope.launch {
                try { delay(350); val found = controller.search(value.trim(), searchSession, proximity); if (request == generation) results = found }
                catch (e: CancellationException) { throw e }
                catch (e: Exception) { if (request == generation) failure = e.message ?: "Search failed" }
                finally { if (request == generation) { loading = false; invalidate() } }
            }
        }
        override fun onGetTemplate(): Template {
            val rows = ItemList.Builder().setNoItemsMessage(failure.ifEmpty { if (query.length < 3) "Enter a destination" else "No destinations found" })
            if (failure.isNotBlank() && results.isNotEmpty()) rows.addItem(Row.Builder().setTitle("Cannot select destination").addText(failure).build())
            for (result in results.take(if (failure.isNotBlank()) 5 else 6)) rows.addItem(Row.Builder().setTitle(result.optString("name")).addText(result.optString("full_address", result.optString("place_formatted")))
                .setImage(icon(ai.asius.app.R.drawable.ic_car_place), Row.IMAGE_TYPE_ICON)
                .setOnClickListener {
                    if (selecting || controller.busy) return@setOnClickListener
                    val device = controller.peer
                    ++generation; task?.cancel(); selecting = true; loading = true; failure = ""; invalidate()
                    task = controller.scope.launch {
                        try {
                            val destination = controller.retrieve(result, searchSession)
                            check(controller.peer == device) { "The selected device changed. Select the destination again." }
                            hostStopped = false
                            controller.navigate(destination)
                            screenManager.popToRoot(); map.follow()
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { failure = e.message ?: "Cannot select destination" }
                        finally { selecting = false; loading = false; invalidate() }
                    }
                }.build())
            if (showMap) {
                val title = Header.Builder().setTitle(query.take(40)).setStartHeaderAction(Action.BACK)
                    .addEndHeaderAction(Action.Builder().setIcon(icon(ai.asius.app.R.drawable.ic_car_search)).setOnClickListener { showMap = false; seedText = query.ifBlank { null }; invalidate() }.build()).build()
                val content = ListTemplate.Builder().setHeader(title).setLoading(loading).apply { if (!loading) setSingleList(rows.build()) }.build()
                return MapWithContentTemplate.Builder().setContentTemplate(content).setMapController(MapController.Builder().setMapActionStrip(mapActions()).build()).build()
            }
            val initialText = seedText
            seedText = null
            return SearchTemplate.Builder(object : SearchTemplate.SearchCallback {
                override fun onSearchTextChanged(searchText: String) { if (searchText != query) search(searchText) }
                override fun onSearchSubmitted(searchText: String) { showMap = true; if (searchText != query || results.isEmpty()) search(searchText); invalidate() }
            }).setHeaderAction(Action.BACK).setSearchHint(if (controller.demoMode) "Demo destinations" else "Where to?")
                .apply {
                    if (initialText != null) setInitialSearchText(initialText)
                    if (selecting) setLoading(true) else setItemList(rows.build())
                }.build()
        }
    }
}
