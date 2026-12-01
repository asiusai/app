package ai.asius.app.car

import android.content.Intent
import android.content.pm.ApplicationInfo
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
        map = CarMap(controller, carContext, cluster)
        if (!cluster) notifications = CarNavigationNotifications(carContext)
        carContext.getCarService(AppManager::class.java).setSurfaceCallback(map)
        val navigation = carContext.getCarService(NavigationManager::class.java)
        if (!cluster) navigation.setNavigationManagerCallback(object : NavigationManagerCallback {
            override fun onAutoDriveEnabled() { controller.startDemo(); carContext.getCarService(ScreenManager::class.java).popToRoot() }
            override fun onStopNavigation() {
                hostStopped = true; stoppedDestination = destinationKey(); controller.stopNavigation(); endGuidance()
            }
        })
        stopObserving = controller.observe {
            if (!cluster) updateAlerts()
            if (!refreshPending) {
                refreshPending = true
                refreshHandler.postDelayed(refresh, 250)
            }
        }
        var initialIntent: Intent? = intent
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                if (!cluster) initialIntent?.let { initialIntent = null; handleIntent(it); updateGuidance(); updateAlerts() }
            }
            override fun onDestroy(owner: LifecycleOwner) {
                stopObserving?.invoke(); refreshHandler.removeCallbacks(refresh); endGuidance(); map.close(); controller.close(); screens.clear()
                carContext.getCarService(AppManager::class.java).setSurfaceCallback(null)
            }
        })
        return if (cluster) ClusterScreen() else HomeScreen()
    }
    override fun onNewIntent(intent: Intent) { if (!cluster) handleIntent(intent) }
    private fun handleIntent(intent: Intent) {
        if (!controller.initialized) return
        val data = intent.data ?: return
        // Android Auto forwards navigation intents. Treat address text as a search, never as device code.
        val query = if (data.isHierarchical) data.getQueryParameter("q") else android.net.Uri.parse("https://navigation.invalid/?" + data.schemeSpecificPart).getQueryParameter("q")
        if (query.isNullOrBlank()) return
        carContext.getCarService(ScreenManager::class.java).push(SearchScreen(query))
    }
    private fun header(title: String, back: Boolean = false) = Header.Builder().setTitle(title).setStartHeaderAction(if (back) Action.BACK else Action.APP_ICON).build()
    private fun icon(resource: Int, tint: CarColor = CarColor.DEFAULT) = CarIcon.Builder(IconCompat.createWithResource(carContext, resource)).setTint(tint).build()
    private fun action(title: String, resource: Int, click: () -> Unit) = Action.Builder().setTitle(title).setIcon(icon(resource)).setOnClickListener(click).build()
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
            .setIcon(icon(android.R.drawable.ic_dialog_alert, if (notice.error) CarColor.RED else CarColor.YELLOW))
            .addAction(Action.Builder().setTitle("Dismiss").setOnClickListener { manager.dismissAlert(alertId) }.build()).build())
    }
    private fun noticeRow(notice: ai.asius.app.core.CarDeviceNotice) = Row.Builder().setTitle(notice.title.take(80)).addText(notice.detail.take(180))
        .setImage(icon(android.R.drawable.ic_dialog_alert, if (notice.error) CarColor.RED else CarColor.YELLOW), Row.IMAGE_TYPE_ICON).build()
    private fun settingsAction(click: () -> Unit) = Action.Builder()
        .setFlags(Action.FLAG_IS_PERSISTENT)
        .setIcon(icon(ai.asius.app.R.drawable.ic_car_settings)).setOnClickListener(click).build()
    private fun mapActions() = ActionStrip.Builder()
        // The host hides PAN on touchscreens, but requires it to forward touch gestures.
        .addAction(Action.PAN).build()

    private fun phoneSetupAction() = Action.Builder().setTitle("Set up device")
        .setOnClickListener(ParkedOnlyOnClickListener.create {
            screenManager().push(object : Screen(carContext) {
                override fun onGetTemplate(): Template = MessageTemplate.Builder(
                    "Only when safely parked, open Asius on your phone and pair your device."
                ).setHeader(header("Phone setup", true)).build()
            })
        }).build()
    private fun screenManager() = carContext.getCarService(ScreenManager::class.java)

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
    private inner class HomeScreen : ObservedScreen() {
        override fun stateKey() = listOf(controller.initialized, controller.label, controller.device.connection,
            controller.device.gpu, controller.device.notices, controller.busy, controller.error,
            controller.state.fresh, controller.state.started, controller.state.destination, controller.state.metric,
            controller.state.instruction, controller.preview?.optDouble("distance"), controller.preview?.optDouble("duration"),
            controller.destinationName, navigating, hostStopped).joinToString("|")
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
                            setNavigationInfo(RoutingInfo.Builder().setCurrentStep(step(instruction), distance(instruction.getDouble("maneuverDistance"))).build())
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
                    .setActionStrip(ActionStrip.Builder().addAction(search)
                        .addAction(settingsAction { screenManager.push(SettingsScreen()) })
                        .apply { controller.device.notices.firstOrNull()?.let { notice ->
                            addAction(Action.Builder().setTitle("Alerts").setIcon(icon(android.R.drawable.ic_dialog_alert, if (notice.error) CarColor.RED else CarColor.YELLOW))
                                .setOnClickListener { screenManager.push(SettingsScreen()) }.build())
                        } }
                        .addAction(action("End route", ai.asius.app.R.drawable.ic_car_close) { controller.stopNavigation() }).build())
                    .setMapActionStrip(mapActions()).build()
            }
            val actions = ActionStrip.Builder().addAction(search).addAction(settingsAction { screenManager.push(SettingsScreen()) })
            controller.device.notices.firstOrNull()?.let { notice ->
                actions.addAction(Action.Builder().setTitle(notice.title.take(40))
                    .setIcon(icon(android.R.drawable.ic_dialog_alert, if (notice.error) CarColor.RED else CarColor.YELLOW))
                    .setOnClickListener { screenManager.push(SettingsScreen()) }.build())
            }
            return NavigationTemplate.Builder().setActionStrip(actions.build()).setMapActionStrip(mapActions())
                .apply { if (controller.demoMode) setNavigationInfo(MessageInfo.Builder("Demo - choose a destination").build()) }.build()
        }
    }
    private inner class SettingsScreen : ObservedScreen() {
        override fun onGetTemplate(): Template {
            val rows = ItemList.Builder()
            if (notifications?.permissionGranted == false) rows.addItem(Row.Builder().setTitle("Enable navigation notifications")
                .addText("Only when safely parked, allow notifications on your phone.")
                .setOnClickListener(ParkedOnlyOnClickListener.create {
                    carContext.requestPermissions(listOf(android.Manifest.permission.POST_NOTIFICATIONS),
                        androidx.core.content.ContextCompat.getMainExecutor(carContext)) { _, _ -> invalidate(); updateGuidance() }
                }).build())
            rows.addItem(Row.Builder().setTitle(if (controller.demoMode) "Exit demo" else "Try a demo")
                .addText(if (controller.demoMode) "Return to your selected device" else "Simulate navigation without hardware")
                .setOnClickListener(ParkedOnlyOnClickListener.create {
                    if (controller.demoMode) controller.endDemo() else controller.startDemo()
                    screenManager.popToRoot()
                }).build())
            controller.device.notices.forEach { rows.addItem(noticeRow(it)) }
            rows.addItem(Row.Builder().setTitle(controller.label).addText(controller.device.connection)
                    .addText(controller.device.gpuLabel).build())
                .addItem(Row.Builder().setTitle("Use km/h").addText("Speed and distance units")
                    .setToggle(Toggle.Builder { enabled -> controller.setMetric(enabled) }.setChecked(controller.device.metric != false)
                        .setEnabled(!controller.busy && controller.device.metric != null).build()).build())
                .addItem(Row.Builder().setTitle(controller.device.ignition).addText(controller.device.health).addText(controller.device.software).build())
            if (controller.error.isNotBlank()) rows.addItem(Row.Builder().setTitle("Device request failed").addText(controller.error).build())
            return ListTemplate.Builder().setHeader(header("Settings", true)).setSingleList(rows.build()).build()
        }
    }
    private inner class SearchScreen(private val initial: String = "") : ObservedScreen() {
        override fun stateKey() = ""
        private val searchSession = UUID.randomUUID().toString()
        private var query = initial
        private var task: Job? = null
        private var loading = false
        private var results = emptyList<JSONObject>()
        private var failure = ""
        private var showMap = false
        private var generation = 0
        private var selecting = false
        init {
            if (initial.isNotBlank() || controller.demoMode) search(initial)
            lifecycle.addObserver(object : DefaultLifecycleObserver { override fun onDestroy(owner: LifecycleOwner) { task?.cancel() } })
        }
        private fun search(value: String) {
            if (selecting) return
            val request = ++generation
            query = value; task?.cancel(); results = emptyList(); failure = ""
            if (value.trim().length < 3 && !(controller.demoMode && value.isBlank())) { loading = false; invalidate(); return }
            loading = true; invalidate()
            task = controller.scope.launch {
                try { delay(350); val found = controller.search(value.trim(), searchSession); if (request == generation) results = found }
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
                    .addEndHeaderAction(Action.Builder().setIcon(icon(ai.asius.app.R.drawable.ic_car_search)).setOnClickListener { showMap = false; invalidate() }.build()).build()
                val content = ListTemplate.Builder().setHeader(title).setLoading(loading).apply { if (!loading) setSingleList(rows.build()) }.build()
                return MapWithContentTemplate.Builder().setContentTemplate(content).setMapController(MapController.Builder().setMapActionStrip(mapActions()).build()).build()
            }
            return SearchTemplate.Builder(object : SearchTemplate.SearchCallback {
                override fun onSearchTextChanged(searchText: String) { if (searchText != query) search(searchText) }
                override fun onSearchSubmitted(searchText: String) { showMap = true; if (searchText != query || results.isEmpty()) search(searchText); invalidate() }
            }).setHeaderAction(Action.BACK).setSearchHint(if (controller.demoMode) "Demo destinations" else "Where to?").setInitialSearchText(query).setLoading(loading)
                .apply { if (!loading) setItemList(rows.build()) }.build()
        }
    }
}
