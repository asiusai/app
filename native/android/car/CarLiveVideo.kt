package ai.asius.app.car

import ai.asius.app.core.CarLiveVideoPolicy
import ai.asius.app.core.DeviceSession
import ai.asius.app.core.LiveVideoSignal
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlinx.coroutines.*
import org.json.JSONObject
import org.webrtc.*
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class CarLiveVideoLifecycle(
    private val post: (Runnable) -> Unit,
    private val isClosed: () -> Boolean,
    private val onStatus: (String?) -> Unit,
) {
    @Volatile var generation = 0L; private set

    fun isCurrent(attemptGen: Long) = !isClosed() && generation == attemptGen

    fun nextGeneration(): Long = ++generation

    fun report(message: String?, expectedGen: Long? = null) = post(Runnable {
        if (!isClosed() && (expectedGen == null || generation == expectedGen)) onStatus(message)
    })

    fun failStart(attemptGen: Long, message: String, disconnect: () -> Unit, scheduleRetry: () -> Unit): Boolean {
        if (!isCurrent(attemptGen)) return false
        disconnect()
        report(message, generation)
        if (CarLiveVideoPolicy.isRetryableError(message)) scheduleRetry()
        return true
    }
}

internal class CarLiveVideoDisposals {
    private val lock = Any()
    private val pending = linkedSetOf<CountDownLatch>()

    fun track(): CountDownLatch = CountDownLatch(1).also { latch ->
        synchronized(lock) { pending.add(latch) }
    }

    fun finish(latch: CountDownLatch) {
        synchronized(lock) { pending.remove(latch) }
        latch.countDown()
    }

    fun awaitAndRelease(release: () -> Unit) {
        val latches = synchronized(lock) { pending.toList() }
        Thread {
            var interrupted = false
            try {
                for (latch in latches) {
                    while (true) {
                        try {
                            latch.await()
                            break
                        } catch (_: InterruptedException) {
                            interrupted = true
                        }
                    }
                }
            } finally {
                if (interrupted) Thread.currentThread().interrupt()
                runCatching { release() }
            }
        }.start()
    }
}

/**
 * Live camera for the car screen: one receive-only H.264 WebRTC stream, as Home in the app.
 * The offer and answer travel only inside the authenticated device session.
 */
class CarLiveVideo(private val context: Context, private val session: DeviceSession, val peer: String, private val onChange: () -> Unit) {
    companion object {
        /** Tests only: replaces the device stream, for screenshots from recorded frames. */
        @androidx.annotation.VisibleForTesting var testSource: ((CarLiveVideo) -> Unit)? = null
        /** Road, Wide, and Cabin, in the order of the car screen's camera buttons. */
        val CAMERAS = listOf("road", "wideRoad", "driver")
        private var initialized = false
        @Synchronized private fun initialize(context: Context) {
            if (initialized) return
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions())
            initialized = true
        }
    }
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** Decoded frames are textures in this context. The renderer shares it. */
    val egl: EglBase = EglBase.create()
    private val disposals = CarLiveVideoDisposals()
    private inner class Resources {
        private val lock = Any()
        private var disposed = false
        private var factoryValue: PeerConnectionFactory? = null
        private var connectionValue: PeerConnection? = null
        private var channelValue: DataChannel? = null

        val connection get() = synchronized(lock) { connectionValue }
        val channel get() = synchronized(lock) { channelValue }
        fun setFactory(value: PeerConnectionFactory) = synchronized(lock) {
            if (disposed) false else { factoryValue = value; true }
        }
        fun setConnection(value: PeerConnection) = synchronized(lock) {
            if (disposed) false else { connectionValue = value; true }
        }
        fun setChannel(value: DataChannel) = synchronized(lock) {
            if (disposed) false else { channelValue = value; true }
        }
        fun dispose() {
            val (owned, latch) = synchronized(lock) {
                if (disposed) return
                disposed = true
                val triple = Triple(channelValue, connectionValue, factoryValue).also {
                    channelValue = null; connectionValue = null; factoryValue = null
                }
                if (triple.first == null && triple.second == null && triple.third == null) return
                triple to disposals.track()
            }
            try {
                Thread {
                    try {
                        runCatching { owned.first?.unregisterObserver() }
                        runCatching { owned.first?.dispose() }
                        runCatching { owned.second?.close() }
                        runCatching { owned.second?.dispose() }
                        runCatching { owned.third?.dispose() }
                    } finally {
                        disposals.finish(latch)
                    }
                }.start()
            } catch (error: Throwable) {
                disposals.finish(latch)
                throw error
            }
        }
    }
    private var startJob: Job? = null
    private var resources: Resources? = null
    @Volatile private var closed = false
    private val lifecycle = CarLiveVideoLifecycle({ main.post(it) }, { closed }) { status = it; onChange() }
    @Volatile private var receiving = false
    /** The renderer for the current car surface, if any. */
    @Volatile var sink: VideoSink? = null
    /** A status for the driving display, or null while video plays. */
    var status: String? = "Connecting camera"; private set
    var camera = 0; private set
    /** The latest inCarState from the stream: model, calibration, and driving state for the lane overlay. Null when stale. */
    var state: JSONObject? = null; private set
    private var stateRequest = 0
    private val requestState = Runnable { requestState() }
    private val stateTimeout = Runnable { if (state != null) { state = null; onChange() }; requestState() }
    @Volatile private var lastFrameAt = 0L
    private var answeredAt = 0L
    private var switchedAt = 0L
    private var retryAttempts = 0
    private val retry = Runnable { if (!closed) restart() }
    private val forward = videoSink(null, null)

    private fun isCurrent(currentGen: Long) = lifecycle.isCurrent(currentGen)

    private fun videoSink(currentGen: Long?, owner: Resources?) = VideoSink { frame ->
        if (currentGen != null && !isCurrent(currentGen)) { owner?.dispose(); return@VideoSink }
        lastFrameAt = SystemClock.elapsedRealtime()
        if (!receiving) { receiving = true; retryAttempts = 0; report(null, currentGen) }
        sink?.onFrame(frame)
    }

    private fun report(message: String?, currentGen: Long? = null) = lifecycle.report(message, currentGen)

    private fun scheduleRetry() {
        if (closed) return
        main.removeCallbacks(retry)
        main.postDelayed(retry, CarLiveVideoPolicy.retryDelayMs(retryAttempts++))
    }

    fun start() {
        if (closed) return
        testSource?.let { it(this); return }
        main.removeCallbacks(retry)
        val currentGen = lifecycle.generation
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val created = Resources()
            var promoted = false
            try {
                val network = context.getSystemService(ConnectivityManager::class.java)
                val online = network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
                val servers = LiveVideoSignal.iceServers(session.call(peer, "prepareLive", JSONObject().put("phoneOnline", online), CarLiveVideoPolicy.PREPARE_LIVE_TIMEOUT_MS))
                if (!isCurrent(currentGen)) return@launch
                initialize(context)
                val factory = PeerConnectionFactory.builder().setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext)).createPeerConnectionFactory()
                if (!created.setFactory(factory)) { factory.dispose(); return@launch }
                if (!isCurrent(currentGen)) return@launch
                val config = PeerConnection.RTCConfiguration(servers.map { server ->
                    PeerConnection.IceServer.builder(server.urls).apply { server.username?.let { setUsername(it) }; server.credential?.let { setPassword(it) } }.createIceServer()
                }).apply {
                    sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                    bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                }
                val relay = servers.any { server -> server.urls.any { it.startsWith("turn:") || it.startsWith("turns:") } }
                val gathered = CompletableDeferred<Unit>()
                val pc = factory.createPeerConnection(config, observer(gathered, relay, currentGen, created)) ?: error("Could not create the camera connection")
                if (!created.setConnection(pc)) { pc.close(); pc.dispose(); return@launch }
                if (!isCurrent(currentGen)) return@launch
                val dataChannel = pc.createDataChannel("data", DataChannel.Init().apply { ordered = true })
                if (!created.setChannel(dataChannel)) { dataChannel.dispose(); return@launch }
                dataChannel.registerObserver(channelObserver(dataChannel, currentGen, created))
                val transceiver = pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY))
                factory.getRtpReceiverCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs
                    .filter { it.mimeType.equals("video/H264", ignoreCase = true) }.takeIf { it.isNotEmpty() }?.let { transceiver.setCodecPreferences(it) }
                if (!isCurrent(currentGen)) return@launch
                resources = created
                promoted = true
                val offer = createDescription(currentGen, created) { pc.createOffer(it, MediaConstraints()) }
                if (!isCurrent(currentGen)) return@launch
                setDescription(currentGen, created) { pc.setLocalDescription(it, offer) }
                // Offers go out once, without trickle ICE. Slow cellular TURN allocations must finish first.
                withTimeoutOrNull(if (relay) 8000 else 1500) { gathered.await() }
                if (!isCurrent(currentGen)) return@launch
                val local = pc.localDescription?.description ?: error("Missing video offer")
                val answer = LiveVideoSignal.answer(session.call(peer, "startStream", LiveVideoSignal.offer(local, CAMERAS[camera]), 40000))
                if (!isCurrent(currentGen)) return@launch
                setDescription(currentGen, created) { pc.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, answer)) }
                if (!isCurrent(currentGen)) return@launch
                answeredAt = SystemClock.elapsedRealtime()
                main.removeCallbacks(watchdog); main.postDelayed(watchdog, 1000)
                if (!receiving) report("Waiting for camera video", currentGen)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = e.message ?: "Camera unavailable"
                if (!lifecycle.failStart(currentGen, message, { disconnect(clearFrame = true) }, ::scheduleRetry)) {
                    created.dispose()
                }
            } finally {
                if (!promoted) created.dispose()
                if (startJob === currentCoroutineContext()[Job]) startJob = null
            }
        }
        startJob = job
        job.start()
    }

    fun selectCamera(index: Int) {
        if (index == camera || index !in CAMERAS.indices) return
        camera = index; state = null; switchedAt = SystemClock.elapsedRealtime()
        if (resources?.channel?.state() == DataChannel.State.OPEN) {
            (sink as? CarVideoRenderer)?.clearFrame()
            sendCamera()
        } else if (!closed) {
            restart()
        }
        onChange()
    }

    /**
     * As in the app's live view: a stream without frames for 5 s starts again (12 s for the initial cellular handshake).
     * A parked device encodes only the camera it started with, so a camera switch freezes the video; then the stream starts
     * again after 2.5 s and asks for the new camera directly.
     */
    private val watchdog: Runnable = Runnable {
        if (closed || resources?.connection == null || answeredAt == 0L) return@Runnable
        val now = SystemClock.elapsedRealtime()
        val switching = switchedAt > answeredAt && lastFrameAt < switchedAt + 500
        val since = maxOf(lastFrameAt, answeredAt, switchedAt)
        val timeout = CarLiveVideoPolicy.watchdogTimeoutMs(receiving, switching)
        if (now - since > timeout) {
            if (!switching) (sink as? CarVideoRenderer)?.clearFrame()
            restart()
        } else main.postDelayed(watchdog, 1000)
    }

    private fun restart() {
        disconnect()
        report("Connecting camera", lifecycle.generation)
        start()
    }

    private fun sendCamera() {
        val channel = resources?.channel?.takeIf { it.state() == DataChannel.State.OPEN } ?: return
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(LiveVideoSignal.cameraSwitch(CAMERAS[camera]).toByteArray()), false))
    }

    /** The lane overlay needs the device's model and calibration, sent on request over the data channel. */
    private fun requestState() {
        main.removeCallbacks(requestState); main.removeCallbacks(stateTimeout)
        val channel = resources?.channel?.takeIf { it.state() == DataChannel.State.OPEN } ?: return
        if (closed) return
        stateRequest++
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(JSONObject().put("type", "inCarState").put("id", stateRequest).toString().toByteArray()), false))
        main.postDelayed(stateTimeout, 2000)
    }

    private fun observer(gathered: CompletableDeferred<Unit>, relay: Boolean, currentGen: Long, owner: Resources) = object : PeerConnection.Observer {
        override fun onSignalingChange(state: PeerConnection.SignalingState) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onIceConnectionReceivingChange(receiving: Boolean) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.complete(Unit)
        }
        override fun onIceCandidate(candidate: IceCandidate) {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            if (candidate.sdp.contains(" typ relay") || (!relay && candidate.sdp.contains(" typ srflx"))) gathered.complete(Unit)
        }
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onAddStream(stream: MediaStream) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onRemoveStream(stream: MediaStream) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onDataChannel(channel: DataChannel) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onRenegotiationNeeded() { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onTrack(transceiver: RtpTransceiver) {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            (transceiver.receiver.track() as? VideoTrack)?.addSink(videoSink(currentGen, owner))
        }
        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            when (state) {
                PeerConnection.PeerConnectionState.DISCONNECTED -> report("Reconnecting camera", currentGen)
                PeerConnection.PeerConnectionState.FAILED -> main.post {
                    if (!isCurrent(currentGen)) { owner.dispose(); return@post }
                    disconnect(clearFrame = true)
                    report("Camera connection failed", lifecycle.generation)
                    scheduleRetry()
                }
                PeerConnection.PeerConnectionState.CONNECTED -> if (receiving) report(null, currentGen)
                else -> {}
            }
        }
    }

    private fun channelObserver(channel: DataChannel, currentGen: Long, owner: Resources) = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previous: Long) { if (!isCurrent(currentGen)) owner.dispose() }
        override fun onStateChange() {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            if (channel.state() == DataChannel.State.OPEN) main.post {
                if (!isCurrent(currentGen)) { owner.dispose(); return@post }
                sendCamera(); requestState()
            }
        }
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (!isCurrent(currentGen)) { owner.dispose(); return }
            if (buffer.binary) return
            val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
            val message = runCatching { JSONObject(String(bytes)) }.getOrNull() ?: return
            when (message.optString("type")) {
                "disconnect" -> {
                    val reason = message.optString("data").ifBlank { "Camera stopped" }
                    main.post {
                        if (!isCurrent(currentGen)) { owner.dispose(); return@post }
                        disconnect()
                        report(reason, lifecycle.generation)
                    }
                }
                // As in the app: ask again 100 ms after each answer; an answer older than 2 s does not count.
                "inCarState" -> main.post {
                    if (!isCurrent(currentGen)) { owner.dispose(); return@post }
                    if (message.optInt("id") != stateRequest) return@post
                    state = message.optJSONObject("state")
                    main.removeCallbacks(stateTimeout); main.removeCallbacks(requestState); main.postDelayed(requestState, 100)
                    onChange()
                }
            }
        }
    }

    private suspend fun createDescription(currentGen: Long, owner: Resources, start: (SdpObserver) -> Unit): SessionDescription = suspendCancellableCoroutine { continuation ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) {
                if (!isCurrent(currentGen)) { owner.dispose(); return }
                if (continuation.isActive) continuation.resume(description)
            }
            override fun onCreateFailure(error: String?) {
                if (!isCurrent(currentGen)) { owner.dispose(); return }
                if (continuation.isActive) continuation.resumeWithException(IllegalStateException(error ?: "Could not create the video offer"))
            }
            override fun onSetSuccess() { if (!isCurrent(currentGen)) owner.dispose() }
            override fun onSetFailure(error: String?) { if (!isCurrent(currentGen)) owner.dispose() }
        })
    }
    private suspend fun setDescription(currentGen: Long, owner: Resources, start: (SdpObserver) -> Unit): Unit = suspendCancellableCoroutine { continuation ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) { if (!isCurrent(currentGen)) owner.dispose() }
            override fun onCreateFailure(error: String?) { if (!isCurrent(currentGen)) owner.dispose() }
            override fun onSetSuccess() {
                if (!isCurrent(currentGen)) { owner.dispose(); return }
                if (continuation.isActive) continuation.resume(Unit)
            }
            override fun onSetFailure(error: String?) {
                if (!isCurrent(currentGen)) { owner.dispose(); return }
                if (continuation.isActive) continuation.resumeWithException(IllegalStateException(error ?: "Invalid video description"))
            }
        })
    }

    /** Stop the stream. The status stays for the driving display. */
    private fun disconnect(releaseEgl: Boolean = false, clearFrame: Boolean = false) {
        lifecycle.nextGeneration()
        startJob?.cancel(); startJob = null
        val old = resources; resources = null
        receiving = false; state = null; answeredAt = 0L
        main.removeCallbacks(requestState); main.removeCallbacks(stateTimeout); main.removeCallbacks(watchdog)
        if (clearFrame) (sink as? CarVideoRenderer)?.clearFrame()
        old?.dispose()
        if (releaseEgl) disposals.awaitAndRelease { egl.release() }
    }

    /** End the stream. Release the renderer that shares [egl] first. */
    fun close() {
        if (closed) return
        closed = true; sink = null
        main.removeCallbacks(retry)
        scope.cancel()
        disconnect(releaseEgl = true)
    }
}
