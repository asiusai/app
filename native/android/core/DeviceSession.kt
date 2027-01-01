package ai.asius.app.core

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import ai.asius.app.BackgroundConnectionService
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/** App-owned session. No Activity, WebView or Capacitor references. Access on Main only. */
class DeviceSession private constructor(private val context: Context) {
    companion object {
        @Volatile private var instance: DeviceSession? = null
        @JvmStatic fun get(context: Context): DeviceSession = instance ?: synchronized(this) {
            instance ?: DeviceSession(context.applicationContext).also { instance = it }
        }
    }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    var listener: ((JSONObject) -> Unit)? = null
    private val store = SessionStore(context)
    private var identity: SessionCrypto? = null
    private var authenticatedHttp: AuthenticatedHttp? = null
    private var recordingKeys: RecordingKeys? = null
    private val sessions = mutableMapOf<String, SecureSession>()
    private val handshakes = mutableMapOf<String, CompletableDeferred<Unit>>()
    private val transportRevision = mutableMapOf<String, Int>()
    private val peerRevision = mutableMapOf<String, Int>()
    private val sends = mapOf("web" to Mutex(), "bluetooth" to Mutex())
    private var peers = JSONObject()
    private var devices = JSONObject()
    private var selected = ""
    private var active = false
    private val activities = SessionActivities()
    private var backgroundService = false
    private var disconnectedAt = 0L
    var phoneSessionOpen = false; private set
    private var carActive = false
    private val observers = linkedSetOf<(JSONObject) -> Unit>()
    val selectedPeer get() = selected
    private var connectionHolds = 0
    private var pairing = false
    private var apiOrigin = "https://api.asius.ai"
    private var relayUrl = "wss://api.asius.ai"
    private var storageOrigin = "https://storage.asius.ai"
    private var relay: RelayLink? = null
    private var relayReady = false
    private var relayConnectedAt = 0L
    private data class WebProbe(val peer: String, val started: Long)
    private var webProbe: WebProbe? = null
    private var relayOpening: CompletableDeferred<Unit>? = null
    private var webState = transport("web")
    private var bleState = transport("bluetooth")
    private var ble: BleLink? = null
    private var bleBusy = false
    private var blePairing = false
    private var bleGeneration = 0
    private var bleAuthorized = false
    private var bleRetry: Job? = null
    private var bleRetryDelay = 500L
    private var lastBleReceive = 0L
    private var blePingId = ""
    private var blePingSentAt = 0L
    private var bluetoothAttempts = 0
    private var relayAttempts = 0
    private var messagesReceived = 0L
    private val pending = mutableMapOf<String, Pending>()
    private val pairings = mutableMapOf<String, Pairing>()
    private val liveStates = LiveStateDecoder()
    private val httpProxy = HttpProxy(
        { peer, method, params -> check(peers.has(peer)); call(peer, method, params, 15000) as JSONObject },
    )
    private val latest = mutableMapOf<String, JSONObject>()
    private val lastSeen = mutableMapOf<String, Long>()
    private val webLastSeen = mutableMapOf<String, Long>()
    private val clockSyncs = mutableMapOf<String, Long>()
    private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
    private var loop: Job? = null
    var connectionChanged: ((String) -> Unit)? = null
    private data class Pending(val peer: String, val kind: String, val result: CompletableDeferred<Any?>)
    private data class Pairing(val kind: String, val result: CompletableDeferred<JSONObject>)
    private fun peerPermissions(peer: String): JSONObject? = peers.optJSONObject(peer)?.optJSONObject("permissions")
    private fun isStoragePeer(peer: String): Boolean {
        val perms = peerPermissions(peer)
        if (perms != null) return !perms.optBoolean("read", false) && !perms.optBoolean("write", false)
        return peers.optJSONObject(peer)?.optString("role") == "storage"
    }
    // Only write peers sync the device clock and serve device HTTP requests (VamOS docs/vamosd.md, "Permissions").
    private fun hasWriteRole(peer: String): Boolean {
        if (!peers.has(peer)) return false
        val perms = peerPermissions(peer)
        if (perms != null) return perms.optBoolean("write", false)
        return peers.optJSONObject(peer)?.optString("role")?.ifEmpty { "write" } == "write"
    }
    fun hasIdentity() = identity != null || store.exists()
    val publicKey get() = identity?.publicKey ?: ""
    val connectionDescription get(): String {
        val name = if (bleAuthorized) peers.optJSONObject(ble?.peer ?: "")?.optString("label", "device") else null
        return if (name == null) "Disconnected" else "Connected to $name"
    }

    private fun transport(kind: String, connected: Boolean = false, connecting: Boolean = false, peer: String = "", error: String? = null): JSONObject =
        JSONObject().put("kind", kind).put("connected", connected).put("connecting", connecting).apply { if (peer.isNotEmpty()) put("peer", peer); if (error != null) put("error", error) }
    private fun emit(type: String, data: JSONObject = JSONObject()) {
        val event = data.put("type", type)
        if (active) listener?.invoke(event)
        observers.toList().forEach { it(JSONObject(event.toString())) }
    }
    fun observe(observer: (JSONObject) -> Unit): () -> Unit { observers.add(observer); return { observers.remove(observer) } }
    fun setCarActive(value: Boolean) { carActive = value; tick() }
    fun selectPeer(peer: String) {
        check(peers.has(peer)) { "Pair the device on your phone first" }
        check(!isStoragePeer(peer)) { "This app can view recordings only for this device" }
        configure(JSONObject().put("peer", peer).put("selectPeer", true).put("bluetoothDevices", devices).put("pairing", false).put("relay", relayUrl))
    }
    private fun state(kind: String, connected: Boolean = false, connecting: Boolean = false, peer: String = "", error: String? = null) {
        val state = transport(kind, connected, connecting, peer, error)
        if (kind == "web") webState = state else bleState = state
        emit("transport", JSONObject(state.toString()))
        connectionChanged?.invoke(connectionDescription)
        if (kind == "bluetooth" && connected) maintainBackgroundService()
    }
    fun initialize(reset: Boolean = false, serverUrls: JSONObject? = null): JSONObject {
        val requested = serverUrls?.let { ServerUrls.parse(it) }
        if (identity != null && !reset) {
            if (requested != null && requested != ServerUrls(apiOrigin, storageOrigin)) {
                // Save before reconnecting. Failed storage must leave the active session intact.
                persist(requested)
                if (relayUrl != requested.relay) closeRelay()
                apiOrigin = requested.api; relayUrl = requested.relay; storageOrigin = requested.storage
                authenticatedHttp = AuthenticatedHttp(identity!!, storageOrigin, apiOrigin = apiOrigin)
            }
            return snapshot()
        }
        val saved = if (reset) null else store.read()
        val source = saved ?: JSONObject()
        val urls = requested ?: ServerUrls.parse(source.optJSONObject("serverUrls"))
        val key = if (saved == null) null else source.getString("privateKey")
        val nextIdentity = SessionCrypto(key?.let { SessionCrypto.unb64(it) } ?: SessionCrypto.random(64))
        val nextRecordingKeys = RecordingKeys(SessionCrypto.unb64(nextIdentity.privateKey))
        val nextPeers = source.optJSONObject("peers") ?: JSONObject()
        // Commit a replacement identity before retiring the previous session.
        store.write(JSONObject().put("privateKey", nextIdentity.privateKey).put("peers", nextPeers)
            .put("bluetoothDevices", source.optJSONObject("bluetoothDevices") ?: JSONObject()).put("selected", source.optString("selected")).put("serverUrls", urls.json()))
        close()
        identity = nextIdentity; recordingKeys = nextRecordingKeys; peers = nextPeers
        apiOrigin = urls.api; relayUrl = urls.relay; storageOrigin = urls.storage
        authenticatedHttp = AuthenticatedHttp(nextIdentity, storageOrigin, apiOrigin = apiOrigin)
        sessions["web"] = SecureSession(nextIdentity, "web"); sessions["bluetooth"] = SecureSession(nextIdentity, "bluetooth")
        devices = source.optJSONObject("bluetoothDevices") ?: JSONObject()
        selected = source.optString("selected")
        loop = scope.launch {
            var count = 0
            while (isActive) {
                if (count++ % 5 == 0) tick()
                checkRelayHealth()
                delay(1000)
            }
        }
        return snapshot()
    }
    fun unwrapRecordingKey(document: JSONObject, keyId: String): ByteArray = (recordingKeys ?: error("App identity is not loaded")).unwrap(document, keyId, publicKey)

    fun snapshot(): JSONObject = JSONObject().put("publicKey", publicKey)
        .put("selected", selected).put("peers", JSONObject(peers.toString())).put("bluetoothDevices", JSONObject(devices.toString()))
        .put("connections", JSONObject().apply { for (peer in peers.keys()) put(peer, connection(peer)) })
        .put("web", JSONObject(webState.toString())).put("bluetooth", JSONObject(bleState.toString()))
        .put("events", JSONArray(latest.values.filter { System.currentTimeMillis() - it.getLong("receivedAt") < 5000 }))
        .put("diagnostics", JSONObject().put("implementation", "kotlin").put("bluetoothAttempts", bluetoothAttempts).put("relayAttempts", relayAttempts)
            .put("messagesReceived", messagesReceived).put("pendingRequests", pending.size).put("active", active)
            .put("phoneSessionOpen", phoneSessionOpen).put("carActive", carActive))

    fun persist(urls: ServerUrls = ServerUrls(apiOrigin, storageOrigin)) { identity?.let { store.write(JSONObject().put("privateKey", it.privateKey).put("peers", peers).put("bluetoothDevices", devices).put("selected", selected).put("serverUrls", urls.json())) } }
    // Pairing and forgetting belong to the native session. UI saves can update labels only.
    fun updatePeers(values: JSONObject) {
        for (key in peers.keys()) {
            val update = values.optJSONObject(key) ?: continue
            val peer = peers.getJSONObject(key)
            for (field in listOf("label", "deviceType")) if (update.has(field) && !update.isNull(field)) peer.put(field, update.getString(field))
        }
        persist()
    }
    fun configure(options: JSONObject) {
        val previousSelected = selected
        val previousDevices = devices.toString()
        val next = if (options.optBoolean("selectPeer")) options.optString("peer") else selected
        if (selected != next) { relay?.leave(selected); relayReady = false; closeBluetooth(); selected = next }
        devices = JSONObject(options.optJSONObject("bluetoothDevices")?.toString() ?: previousDevices)
        pairing = options.optBoolean("pairing", false)
        val nextRelay = options.optString("relay", relayUrl)
        val relayChanged = nextRelay != relayUrl
        if (relayChanged) { closeRelay(); relayUrl = nextRelay }
        // QR pairing can open this room before the UI selects its device.
        if (!relayReady && peers.has(selected) && !isStoragePeer(selected) && relay?.connected(selected) == true) {
            relayReady = true; relayConnectedAt = SystemClock.elapsedRealtime(); state("web", connected = true)
        }
        if (pairing && (!bleBusy || !blePairing)) closeBluetooth()
        // Page switches reconfigure often. Write the encrypted store only when saved state changed.
        if (selected != previousSelected || relayChanged || devices.toString() != previousDevices) persist()
        tick()
        // The UI may have subscribed after the service connected.
        emit("snapshot", snapshot())
    }
    private fun maintainBackgroundService() {
        if (!active || !bleAuthorized || !phoneSessionOpen) return
        try {
            ContextCompat.startForegroundService(context, Intent(context, BackgroundConnectionService::class.java))
            backgroundService = true
        } catch (error: RuntimeException) {
            Log.w("AsiusBluetooth", "Foreground service unavailable: ${error.javaClass.simpleName}")
        }
    }
    fun refreshBackgroundNotification() = maintainBackgroundService()
    fun backgroundServiceStopped() {
        backgroundService = false
        if (!active && phoneSessionOpen) closePhoneSession()
    }
    fun activityStarted(owner: Any) {
        activities.start(owner)
        setActive(true)
    }
    fun activityStopped(owner: Any, changingConfiguration: Boolean) {
        if (activities.stop(owner, changingConfiguration)) setActive(false)
    }
    fun activityDestroyed(owner: Any, finishing: Boolean) {
        if (activities.destroy(owner, finishing)) closePhoneSession()
    }
    private fun setActive(value: Boolean) {
        if (value && !active) { bleRetry?.cancel(); bleRetry = null; bleRetryDelay = 500L }
        active = value
        if (value) { phoneSessionOpen = true; maintainBackgroundService() }
        if (!value && !backgroundService && connectionHolds == 0) { closePhoneSession(); return }
        tick()
        if (value && identity != null) emit("snapshot", snapshot())
    }
    fun closePhoneSession() {
        phoneSessionOpen = false; active = false
        backgroundService = false
        context.stopService(Intent(context, BackgroundConnectionService::class.java))
        pairings.values.forEach { it.result.cancel() }; pairings.clear()
        // A projected car session has its own lifetime and can remain open.
        if (!carActive) { closeBluetooth(); closeRelay() }
        tick()
    }
    // Keep Bluetooth while an OS connection prompt temporarily pauses the Activity.
    fun holdConnection(): () -> Unit {
        connectionHolds++
        var released = false
        return { if (!released) { released = true; connectionHolds--; tick() } }
    }
    private fun tick() {
        if (identity == null) return
        if (bleAuthorized) disconnectedAt = 0L
        else if (backgroundService) {
            if (disconnectedAt == 0L) disconnectedAt = SystemClock.elapsedRealtime()
            if (!active && SystemClock.elapsedRealtime() - disconnectedAt >= 60000) { closePhoneSession(); return }
        }
        val background = carActive || (phoneSessionOpen && (connectionHolds > 0 || backgroundService))
        // A storage app reads recordings from the storage server only. The device refuses its sessions.
        val wantConnection = (active || background) && !isStoragePeer(selected)
        if (wantConnection) {
            checkRelayHealth()
            if (relayUrl.isNotEmpty() && selected.isNotEmpty() && relay?.connected(selected) != true && relayOpening == null) scope.launch { runCatching { connect(relayUrl) } }
        } else if (pairings.isEmpty()) closeRelay()
        if (!active && !background) closeBluetooth()
        if (wantConnection && !pairing && !bleAuthorized && !bleBusy && bleRetry == null && peers.has(selected) && devices.has(selected)) {
            scope.launch { runCatching { connectBluetooth(devices.getString(selected), selected, false) } }
        }
        if (bleAuthorized) {
            if (SystemClock.elapsedRealtime() - lastBleReceive > 30000) { closeBluetooth(); retryBluetooth() }
            else scope.launch { runCatching { send(selected, JSONObject().put("type", "ble-ping").put("id", UUID.randomUUID().toString()).toString(), "bluetooth") } }
        }
    }
    private fun checkRelayHealth() {
        val running = !isStoragePeer(selected) && (active || carActive || (phoneSessionOpen && (connectionHolds > 0 || backgroundService)))
        if (!running || !relayReady || pairing || pairings.isNotEmpty() || !peers.has(selected)) { webProbe = null; return }
        if (webProbe?.peer != selected) webProbe = null
        val now = SystemClock.elapsedRealtime()
        webProbe?.let {
            if (now - it.started >= 3000) { closeRelay(); tick() }
            return
        }
        if (now - (webLastSeen[selected] ?: relayConnectedAt) < 5000) return
        val peer = selected
        webProbe = WebProbe(peer, now)
        // Use the relay even when Bluetooth works. Device traffic cancels the probe.
        scope.launch { runCatching {
            request(peer, JSONObject().put("jsonrpc", "2.0").put("method", "echo")
                .put("params", JSONObject().put("message", UUID.randomUUID().toString())), "web", 3000)
        } }
    }
    private fun retryBluetooth() {
        val wantConnection = !isStoragePeer(selected) && (active || carActive || (phoneSessionOpen && (connectionHolds > 0 || backgroundService)))
        if (bleRetry != null || bleBusy || bleAuthorized || pairing || !wantConnection || !peers.has(selected) || !devices.has(selected)) return
        val delayMs = bleRetryDelay
        bleRetryDelay = (bleRetryDelay * 2).coerceAtMost(5000L)
        bleRetry = scope.launch {
            delay(delayMs)
            bleRetry = null
            tick()
        }
    }
    private fun relayLink(): RelayLink {
        relay?.let { return it }
        val link = RelayLink(scope, http, identity ?: error("App identity is not loaded"), relayUrl)
        link.onMessage = { body ->
            if (relay === link) {
                receive(body, "web")
            }
        }
        link.onClose = { peer, error ->
            peerRevision[peer] = (peerRevision[peer] ?: 0) + 1
            sessions["web"]?.forget(peer)
            val reason = error ?: "Room closed"
            if (pairings[peer]?.kind == "web") pairings[peer]?.result?.completeExceptionally(IllegalStateException(reason))
            handshakes.remove("web:$peer")?.completeExceptionally(IllegalStateException(reason))
            pending.values.filter { it.kind == "web" && it.peer == peer }.forEach { it.result.completeExceptionally(IllegalStateException(reason)) }
            if (peer == selected && relay === link) { relayReady = false; webLastSeen.remove(peer); webProbe = null; state("web", error = error) }
        }
        relay = link; return link
    }
    suspend fun openRelayRoom(peer: String, invitation: String? = null, handoff: Boolean = false) {
        check(phoneSessionOpen || carActive) { "Open Asius to connect" }
        relayLink().join(peer, invitation, handoff)
    }
    fun closeRelayRoom(peer: String) { relay?.leave(peer) }
    suspend fun connect(url: String) {
        require(url.isNotEmpty()) { "Relay is disabled. Use Bluetooth." }
        check(phoneSessionOpen || carActive) { "Open Asius to connect" }
        if (relayUrl != url) { closeRelay(); relayUrl = url }
        if (selected.isEmpty()) { relayLink(); return }
        if (isStoragePeer(selected)) return
        if (relay?.connected(selected) == true) return
        relayOpening?.let { it.await(); return }
        val opening = CompletableDeferred<Unit>(); relayOpening = opening
        relayAttempts++; state("web", connecting = true)
        val peer = selected
        try {
            openRelayRoom(peer)
            if (selected == peer) { relayReady = true; relayConnectedAt = SystemClock.elapsedRealtime(); webLastSeen.clear(); state("web", connected = true) }
            opening.complete(Unit)
            scope.launch { runCatching { send(peer, JSONObject().put("type", "event").put("name", "session").toString(), "web") } }
        } catch (error: Exception) { opening.completeExceptionally(error); state("web", error = error.message); throw error }
        finally { if (relayOpening === opening) relayOpening = null }
    }

    suspend fun connectBluetooth(address: String, expected: String?, pair: Boolean): JSONObject {
        check(phoneSessionOpen || carActive) { "Open Asius to connect" }
        if (!pair && !expected.isNullOrEmpty()) check(!isStoragePeer(expected)) { "This app can view recordings only for this device" }
        if (bleBusy) {
            check(pair && !blePairing) { "Bluetooth is already connecting" }
            closeBluetooth()
        }
        closeBluetooth()
        val revision = bleGeneration
        bleBusy = true; blePairing = pair; bluetoothAttempts++
        val startedAt = SystemClock.elapsedRealtime()
        Log.d("AsiusBluetooth", "Connection attempt $bluetoothAttempts")
        state("bluetooth", connecting = true, peer = expected ?: "")
        fun newLink(): BleLink {
            lateinit var candidate: BleLink
            candidate = BleLink(context, { text -> scope.launch {
                try { receive(JSONObject(text), "bluetooth") } catch (error: Exception) { emit("error", JSONObject().put("message", error.message)) }
            } }, { scope.launch {
                if (ble === candidate && !candidate.connected) {
                    bleAuthorized = false; state("bluetooth", peer = expected ?: selected); rejectPending("bluetooth")
                    retryBluetooth()
                }
            } })
            return candidate
        }
        var link = newLink()
        ble = link
        try {
            try {
                link.open(address, pair, { peers.has(it) }, expected)
            } catch (error: BleGattStatusException) {
                if (error.status != 133) throw error
                Log.w("AsiusBluetooth", "Retrying once after transient GATT 133")
                if (ble === link) ble = null
                link.close()
                delay(500)
                link = newLink()
                ble = link
                link.open(address, pair, { peers.has(it) }, expected)
            }
            val peer = link.peer
            if (pair) {
                val confirmation = CompletableDeferred<JSONObject>()
                val entry = Pairing("bluetooth", confirmation)
                pairings[peer] = entry
                try {
                    send(peer, JSONObject().put("type", "ble-pair-request").put("publicKey", publicKey).put("storagePublicKey", recordingKeys!!.publicKey).put("id", UUID.randomUUID().toString()).put("label", "Android app").toString(), "bluetooth", true)
                    withTimeout(20000) { confirmation.await() }
                } finally { if (pairings[peer] === entry) pairings.remove(peer) }
            } else {
                check(peers.has(peer)) { "Pair this device before connecting" }
                check(!isStoragePeer(peer)) { "This app can view recordings only for this device" }
                request(peer, JSONObject().put("type", "ble-session"), "bluetooth", 10000, true)
            }
            check(ble === link && link.connected && peers.has(peer)) { "Bluetooth connection was replaced" }
            bleAuthorized = true; lastBleReceive = SystemClock.elapsedRealtime()
            bleRetryDelay = 500L
            devices.put(peer, address); selected = peer; persist()
            state("bluetooth", connected = true, peer = peer)
            Log.i("AsiusBluetooth", "Authorized after ${SystemClock.elapsedRealtime() - startedAt} ms")
            syncClock(peer)
            return JSONObject().put("publicKey", peer).put("deviceId", address)
        } catch (error: Exception) {
            Log.w("AsiusBluetooth", "Connection failed after ${SystemClock.elapsedRealtime() - startedAt} ms: ${error.javaClass.simpleName}")
            link.close(); if (ble === link) { ble = null; bleAuthorized = false }
            if (revision == bleGeneration && (phoneSessionOpen || carActive)) state("bluetooth", peer = expected ?: link.peer, error = error.message ?: "Bluetooth connection failed")
            throw error
        } finally {
            if (revision == bleGeneration) { bleBusy = false; blePairing = false; if (!pair) retryBluetooth() }
        }
    }
    private suspend fun receive(body: JSONObject, kind: String) {
        if (kind == "bluetooth" && body.optString("type") == "peer" && body.optString("to") != publicKey) return
        if (body.optString("type") == "error") { emit("error", JSONObject().put("message", body.optString("error"))); return }
        check(body.getString("type") == "peer" && body.getString("to") == publicKey)
        val from = body.getString("from")
        if (kind == "bluetooth") check(from == ble?.peer) { "Unexpected Bluetooth sender" }
        val wire = JSONObject(body.getString("payload"))
        check(wire.getString("from") == from && (wire.optString("type") == "status" || wire.getString("to") == publicKey)) { "Session envelope mismatch" }
        val result = sessions.getValue(kind).receive(wire)
        result.reply?.let { sendWire(it, kind) }
        if (result.ready) handshakes["$kind:$from"]?.complete(Unit)
        val text = result.text ?: return
        receiveText(text, from, kind)
    }
    private suspend fun receiveText(text: String, from: String, kind: String) {
        messagesReceived++; lastSeen[from] = System.currentTimeMillis()
        if (kind == "web" && peers.has(from)) {
            webLastSeen[from] = SystemClock.elapsedRealtime()
            if (webProbe?.peer == from) webProbe = null
        }
        if (kind == "bluetooth") lastBleReceive = SystemClock.elapsedRealtime()
        emit("activity", JSONObject().put("kind", kind).put("peer", from))
        val message = JSONObject(text)
        val id = message.optString("id")
        val waiting = pending[id]
        if (waiting != null && waiting.peer == from && waiting.kind == kind) {
            if (message.has("error")) waiting.result.completeExceptionally(DeviceRpcException.from(message.opt("error")))
            else if (message.optString("type") == "ble-session") { check(message.optBoolean("ready")); waiting.result.complete(true) }
            else if (message.optString("jsonrpc") == "2.0" && message.has("result")) waiting.result.complete(message.opt("result"))
            return
        }
        when (message.optString("type")) {
            "pair-response" -> {
                val confirmation = pairings[from] ?: return
                if (confirmation.kind != kind) return
                check(message.getString("publicKey") == from)
                val rawPerms = message.optJSONObject("permissions")
                val write = rawPerms?.optBoolean("write", false) ?: true
                val read = (rawPerms?.optBoolean("read", false) ?: true) || write
                val storage = (rawPerms?.optBoolean("storage", true) ?: true) || write
                val permissions = JSONObject().put("storage", storage).put("read", read).put("write", write)
                val peer = JSONObject().put("publicKey", from).put("label", message.optString("name").ifEmpty { "Device" }).put("deviceType", message.optString("deviceType")).put("permissions", permissions)
                peers.put(from, peer); persist(); confirmation.result.complete(peer); emit("paired", JSONObject().put("peer", peer))
            }
            "ble-error" -> {
                val error = DeviceRpcException.from(message.opt("error"))
                if (pairings[from]?.kind == kind) pairings[from]?.result?.completeExceptionally(error)
                emit("pairError", JSONObject().put("from", from).put("message", error.message).put("code", error.code ?: JSONObject.NULL))
            }
            "event" -> {
                val name = message.getString("name")
                if (name == "liveState" && !peers.has(from)) return
                val payload = if (name == "liveState") liveStates.receive(from, kind, message.optJSONObject("payload")) ?: return else message.opt("payload")
                val event = JSONObject().put("name", name).put("payload", payload).put("from", from).put("receivedAt", System.currentTimeMillis())
                if (name == "liveState" && peers.has(from)) {
                    latest[from] = event
                    if (hasWriteRole(from)) httpProxy.update(from, (payload as? JSONObject)?.optJSONArray("httpRequests"), scope)
                    val label = (payload as? JSONObject)?.optString("deviceName")
                    if (!label.isNullOrBlank() && peers.getJSONObject(from).optString("label") != label) { peers.getJSONObject(from).put("label", label); persist() }
                }
                emit("event", JSONObject(event.toString()))
            }
            "ble-pong" -> if (kind == "bluetooth" && message.optString("id") == blePingId) {
                emit("bleLatency", JSONObject().put("peer", from).put("milliseconds", SystemClock.elapsedRealtime() - blePingSentAt))
                blePingId = ""
            }
            else -> emit("message", JSONObject().put("from", from).put("text", text).put("kind", kind))
        }
        syncClock(from)
    }
    private suspend fun sendWire(wire: JSONObject, kind: String): Boolean {
        val envelope = JSONObject().put("type", "peer").put("from", publicKey).put("to", wire.getString("to")).put("payload", wire.toString())
        if (kind == "bluetooth") {
            val link = ble ?: return false
            if (!link.connected || link.peer != wire.getString("to")) return false
            link.send(envelope.toString()); return true
        }
        return relay?.send(envelope) == true
    }
    private suspend fun establish(peer: String, kind: String) {
        val session = sessions.getValue(kind)
        if (session.ready(peer)) return
        val key = "$kind:$peer"
        handshakes[key]?.let { withTimeout(15000) { it.await() }; return }
        val pending = CompletableDeferred<Unit>(); handshakes[key] = pending
        try {
            check(sendWire(session.begin(peer), kind)) { "Could not start secure session" }
            withTimeout(15000) { pending.await() }
        } finally { if (handshakes[key] === pending) handshakes.remove(key) }
    }
    suspend fun send(to: String, text: String, preferred: String? = null, handshake: Boolean = false): Boolean {
        check(identity != null) { "App identity is not loaded" }
        val viaBle = preferred != "web" && ble?.peer == to && ble?.connected == true && (bleAuthorized || handshake)
        if (preferred == "bluetooth" && !viaBle) return false
        val kind = if (viaBle) "bluetooth" else "web"
        if (!viaBle && relay?.canSend(to) != true) return false
        val revision = transportRevision[kind] ?: 0
        val peerVersion = peerRevision[to]
        establish(to, kind)
        return sends.getValue(kind).withLock {
            check(revision == (transportRevision[kind] ?: 0)) { "Device connection changed" }
            check(kind != "web" || peerVersion == peerRevision[to]) { "Device room changed" }
            if (viaBle) {
                val ping = runCatching { JSONObject(text) }.getOrNull()
                if (ping?.optString("type") == "ble-ping") { blePingId = ping.getString("id"); blePingSentAt = SystemClock.elapsedRealtime() }
            }
            sendWire(sessions.getValue(kind).encrypt(to, text), kind)
        }
    }
    private suspend fun request(peer: String, body: JSONObject, kind: String, timeout: Long, handshake: Boolean = false): Any? {
        val id = UUID.randomUUID().toString()
        body.put("id", id)
        val result = CompletableDeferred<Any?>(); pending[id] = Pending(peer, kind, result)
        try {
            return withTimeout(timeout) {
                check(send(peer, body.toString(), kind, handshake)) { "Device transport is not connected" }
                result.await()
            }
        } catch (error: TimeoutCancellationException) { throw IllegalStateException("${body.optString("method", "Bluetooth session")} timed out") }
        finally { pending.remove(id) }
    }
    suspend fun call(peer: String, method: String, params: Any?, timeout: Long): Any? {
        val hasLease = (params as? JSONObject)?.optString("lease", "").orEmpty().isNotEmpty()
        val networkOnly = method == "startStream" && !hasLease
        val kind = if (!networkOnly && bleAuthorized && ble?.peer == peer) "bluetooth" else "web"
        check(!networkOnly || relayReady) { "Connect to the internet for video" }
        return request(peer, JSONObject().put("jsonrpc", "2.0").put("method", method).apply { if (params != null && params != JSONObject.NULL) put("params", params) }, kind, timeout.coerceIn(100, 900000))
    }
    fun connection(peer: String): JSONObject = JSONObject()
        .put("bluetooth", bleAuthorized && ble?.peer == peer)
        .put("internet", relayReady && webLastSeen[peer]?.let { SystemClock.elapsedRealtime() - it < 12000 } == true)
    suspend fun probeInternet(peer: String) {
        if (!relayReady || !peers.has(peer) || isStoragePeer(peer)) return
        request(peer, JSONObject().put("jsonrpc", "2.0").put("method", "echo").put("params", JSONObject().put("message", "car")), "web", 5000)
    }
    suspend fun pair(token: String): JSONObject {
        val parts = token.split('.')
        require(parts.size == 3) { "Invalid pairing token" }
        val decoded = JSONObject(String(SessionCrypto.unb64(parts[1])))
        val peer = decoded.getString("to")
        val valid = SessionCrypto.verifyToken(token, peer)
        check(valid.getString("type") == "pair")
        openRelayRoom(peer, valid.getString("jti"))
        check(!pairings.containsKey(peer)) { "Pairing is already in progress" }
        val confirmation = CompletableDeferred<JSONObject>()
        val entry = Pairing("web", confirmation)
        pairings[peer] = entry
        try {
            check(send(peer, JSONObject().put("type", "pair-request").put("publicKey", publicKey).put("storagePublicKey", recordingKeys!!.publicKey).put("pairToken", token).put("label", "Android app").toString(), "web"))
            return withTimeout(20000) { confirmation.await() }
        } finally { if (pairings[peer] === entry) pairings.remove(peer) }
    }
    fun cancelPair(peer: String) { pairings.remove(peer)?.result?.cancel() }
    suspend fun authenticatedRequest(service: String, path: String, method: String, body: String?, storageOrigin: String? = null): JSONObject =
        (authenticatedHttp ?: error("App identity is not loaded")).request(service, path, method, body, requestedStorageOrigin = storageOrigin)
    fun forget(peer: String) {
        closeRelayRoom(peer)
        if (ble?.peer == peer) closeBluetooth()
        peers.remove(peer); devices.remove(peer); latest.remove(peer); lastSeen.remove(peer); webLastSeen.remove(peer)
        if (selected == peer) selected = ""
        persist()
    }
    private fun syncClock(peer: String) {
        if (!hasWriteRole(peer)) return
        val now = SystemClock.elapsedRealtime()
        if (now - (clockSyncs[peer] ?: -60000) < 60000) return
        clockSyncs[peer] = now
        scope.launch { runCatching {
            val challenge = call(peer, "getTimeChallenge", null, 10000) as JSONObject
            call(peer, "syncTime", JSONObject().put("challenge", challenge.getString("challenge")).put("unixTimeMs", System.currentTimeMillis()), 10000)
        } }
    }
    private fun rejectPending(kind: String) {
        transportRevision[kind] = (transportRevision[kind] ?: 0) + 1
        sessions[kind]?.clear()
        handshakes.filterKeys { it.startsWith("$kind:") }.values.forEach { it.completeExceptionally(IllegalStateException("$kind connection closed")) }
        handshakes.keys.removeAll { it.startsWith("$kind:") }
        pending.values.filter { it.kind == kind }.forEach { it.result.completeExceptionally(IllegalStateException("$kind connection closed")) }
        pairings.values.filter { it.kind == kind }.forEach { it.result.completeExceptionally(IllegalStateException("$kind connection closed")) }
    }
    private fun closeRelay() {
        val link = relay; relay = null; relayReady = false; webProbe = null; webLastSeen.clear(); link?.close()
        relayOpening?.cancel(); relayOpening = null; rejectPending("web")
        state("web")
    }
    private fun closeBluetooth() {
        bleGeneration++; bleBusy = false; blePairing = false
        bleRetry?.cancel(); bleRetry = null
        blePingId = ""; val link = ble; ble = null; bleAuthorized = false; link?.close(); rejectPending("bluetooth"); state("bluetooth", peer = link?.peer ?: selected)
    }
    fun close(kind: String? = null) {
        if (kind == null) { loop?.cancel(); loop = null; latest.clear(); lastSeen.clear(); clockSyncs.clear(); pairings.values.forEach { it.result.cancel() }; pairings.clear() }
        if (kind != "bluetooth") closeRelay()
        if (kind != "web") closeBluetooth()
    }

}
