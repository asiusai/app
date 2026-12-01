package ai.asius.app.car

import ai.asius.app.core.*
import android.content.Context
import android.os.SystemClock
import kotlinx.coroutines.*
import org.json.JSONObject

/** Native navigation state shared by all car screens; no WebView or second device connection. */
class CarController private constructor(context: Context) {
    companion object {
        private var shared: CarController? = null
        private var users = 0
        fun acquire(context: Context): CarController {
            val controller = shared ?: CarController(context.applicationContext).also { shared = it; it.start() }
            users++
            return controller
        }
    }
    val core = DeviceSession.get(context)
    private val api = NavigationClient(core)
    private val demoMap = CarDemoMap(context.getString(ai.asius.app.R.string.mapbox_access_token))
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val observers = linkedSetOf<() -> Unit>()
    fun observe(observer: () -> Unit): () -> Unit { observers.add(observer); return { observers.remove(observer) } }
    private fun changed() { observers.toList().forEach { it() } }
    var state = CarNavigationState.from(null); private set
    var device = CarDeviceState.from(null, JSONObject()); private set
    var error = ""; private set
    var busy = false; private set
    var destinationName = "Destination"; private set
    var route = emptyList<NavPoint>(); private set
    var preview: JSONObject? = null; private set
    var initialized = false; private set
    private var unsubscribe: (() -> Unit)? = null
    private var routeTask: Job? = null
    private var routeKey = ""
    private var lastPeer = ""
    private var demo: CarDemo? = null
    private var demoTime = 0L
    private var retainingCore = false
    val demoMode get() = demo != null
    val peer get() = if (demoMode) "car-demo" else core.selectedPeer
    val label get() = if (demoMode) "Asius demo" else core.snapshot().optJSONObject("peers")?.optJSONObject(peer)?.optString("label", "Asius") ?: "Asius"
    fun start() {
        try {
            if (core.hasIdentity()) core.initialize()
            retainCore(core.publicKey.isNotEmpty())
        } catch (e: Exception) { error = e.message ?: "Could not load the app identity" }
        // Review simulation remains available even when saved device access cannot be loaded.
        unsubscribe = core.observe { if (it.optString("type") in setOf("event", "snapshot", "transport", "paired")) update() }
        scope.launch {
            while (isActive) { update(); delay(1000) }
        }
        scope.launch {
            while (isActive) {
                if (!demoMode && initialized) runCatching { core.probeInternet(peer) }
                delay(5000)
            }
        }
    }
    fun startDemo() {
        if (demoMode || busy) return
        routeTask?.cancel(); routeTask = null; routeKey = ""
        demo = CarDemo(demoMap::request); demoTime = SystemClock.elapsedRealtime()
        retainCore(false); error = ""; update()
    }
    fun endDemo() {
        if (!demoMode) return
        demo = null; error = ""; retainCore(core.publicKey.isNotEmpty()); update()
    }
    private fun retainCore(enabled: Boolean) {
        if (retainingCore == enabled) return
        retainingCore = enabled; core.setCarActive(enabled)
    }
    private fun update() {
        demo?.let {
            val now = SystemClock.elapsedRealtime()
            it.advance((now - demoTime).coerceAtLeast(0) / 1000.0); demoTime = now
            initialized = true; state = it.state(); device = it.device(); route = it.route
            destinationName = it.destinationName; preview = it.preview; lastPeer = peer
            changed(); return
        }
        initialized = core.publicKey.isNotEmpty() && core.snapshot().getJSONObject("peers").has(peer)
        // A first pairing can complete while the car screen remains open.
        retainCore(core.publicKey.isNotEmpty())
        if (lastPeer != peer) {
            lastPeer = peer; routeKey = ""; routeTask?.cancel(); route = emptyList(); preview = null; destinationName = "Destination"
        }
        val events = core.snapshot().getJSONArray("events")
        val event = (0 until events.length()).map { events.getJSONObject(it) }.firstOrNull { it.optString("from") == peer && it.optString("name") == "liveState" }
        state = CarNavigationState.from(event)
        device = CarDeviceState.from(event, core.connection(peer))
        if (state.fresh && state.destination == null) { routeKey = ""; routeTask?.cancel(); routeTask = null; route = emptyList(); preview = null }
        val destination = state.destination
        val navigation = event?.optJSONObject("payload")?.optJSONObject("navigation")
        val revision = navigation?.optString("revision", "").orEmpty()
        if (destination != null && revision.isNotEmpty()) {
            val key = "$peer:$revision"
            if (key != routeKey) {
                routeKey = key; routeTask?.cancel(); route = emptyList(); preview = null
                val device = peer
                routeTask = scope.launch {
                    try {
                        val result = api.route(device, revision)
                        if (key != routeKey) return@launch
                        preview = result
                        val points = result.getJSONObject("geometry").getJSONArray("coordinates")
                        route = (0 until points.length()).mapNotNull {
                            val point = points.getJSONArray(it)
                            NavPoint.parse(JSONObject().put("latitude", point.getDouble(1)).put("longitude", point.getDouble(0)))
                        }
                        error = ""
                        changed()
                    } catch (failure: Exception) {
                        if (key == routeKey) { delay(2000); routeKey = "" }
                    }
                }
            }
        } else if (state.fresh) {
            routeTask?.cancel(); routeKey = ""; route = emptyList(); preview = null
        }
        changed()
    }
    fun setMetric(enabled: Boolean) {
        demo?.let { it.metric = enabled; update(); return }
        setBoolean("IsMetric", "Speed units", enabled) { it.metric }
    }
    suspend fun search(query: String, session: String): List<JSONObject> =
        demo?.search(query, session) ?: api.search(peer, query, session, state.position)
    suspend fun retrieve(suggestion: JSONObject, session: String): JSONObject =
        demo?.retrieve(suggestion, session) ?: api.retrieve(peer, suggestion, session)
    private fun setBoolean(param: String, label: String, enabled: Boolean, value: (CarDeviceState) -> Boolean?) {
        if (busy || value(device) == null) return
        val selected = peer
        operation {
            val result = core.call(selected, "saveParams", JSONObject().put("params_to_update", JSONObject().put(param, enabled)), 10000) as? JSONObject
            check(result?.optString(param) == "ok") { "The device did not accept $label" }
            withTimeoutOrNull(5000) {
                while (peer == selected && value(device) != enabled) delay(100)
            }
            check(peer == selected && value(device) == enabled) { "$label was not confirmed by the device" }
        }
    }
    suspend fun navigate(destination: JSONObject) {
        check(NavPoint.parse(destination) != null) { "Invalid destination" }
        check(!busy) { "Wait for the current navigation request" }
        busy = true; error = ""; changed()
        val selected = peer
        try {
            val simulation = demo
            if (simulation != null) { simulation.navigate(destination); demoTime = SystemClock.elapsedRealtime(); update() }
            else api.navigate(selected, destination)
            check(peer == selected) { "The selected device changed" }
            destinationName = destination.optString("name", "Destination")
        } finally { busy = false; changed() }
    }
    fun stopNavigation() {
        demo?.let { it.stop(); update(); return }
        operation { api.stop(peer); routeTask?.cancel(); routeKey = ""; route = emptyList(); preview = null }
    }
    fun operation(action: suspend () -> Unit) {
        if (busy) return
        busy = true; error = ""; changed()
        scope.launch {
            try { action() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message ?: "Device request failed" }
            finally { busy = false; changed() }
        }
    }
    fun close() {
        check(users > 0)
        if (--users > 0) return
        unsubscribe?.invoke(); unsubscribe = null; scope.cancel(); core.setCarActive(false); observers.clear(); shared = null
    }
}
