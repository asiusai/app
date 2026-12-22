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
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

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
    private var factory: PeerConnectionFactory? = null
    private var connection: PeerConnection? = null
    private var channel: DataChannel? = null
    private var closed = false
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
    private val forward = VideoSink { frame ->
        lastFrameAt = SystemClock.elapsedRealtime()
        if (!receiving) { receiving = true; retryAttempts = 0; report(null) }
        sink?.onFrame(frame)
    }

    private fun report(message: String?) = main.post { if (!closed) { status = message; onChange() } }

    private fun scheduleRetry() {
        if (closed) return
        main.removeCallbacks(retry)
        main.postDelayed(retry, CarLiveVideoPolicy.retryDelayMs(retryAttempts++))
    }

    fun start() {
        testSource?.let { it(this); return }
        main.removeCallbacks(retry)
        scope.launch {
            try {
                val network = context.getSystemService(ConnectivityManager::class.java)
                val online = network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
                val servers = LiveVideoSignal.iceServers(session.call(peer, "prepareLive", JSONObject().put("phoneOnline", online), CarLiveVideoPolicy.PREPARE_LIVE_TIMEOUT_MS))
                if (closed) return@launch
                initialize(context)
                val factory = PeerConnectionFactory.builder().setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext)).createPeerConnectionFactory()
                this@CarLiveVideo.factory = factory
                val config = PeerConnection.RTCConfiguration(servers.map { server ->
                    PeerConnection.IceServer.builder(server.urls).apply { server.username?.let { setUsername(it) }; server.credential?.let { setPassword(it) } }.createIceServer()
                }).apply {
                    sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                    bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                }
                val relay = servers.any { server -> server.urls.any { it.startsWith("turn:") || it.startsWith("turns:") } }
                val gathered = CompletableDeferred<Unit>()
                val pc = factory.createPeerConnection(config, observer(gathered, relay)) ?: error("Could not create the camera connection")
                connection = pc
                channel = pc.createDataChannel("data", DataChannel.Init().apply { ordered = true }).also { it.registerObserver(channelObserver(it)) }
                val transceiver = pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY))
                factory.getRtpReceiverCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs
                    .filter { it.mimeType.equals("video/H264", ignoreCase = true) }.takeIf { it.isNotEmpty() }?.let { transceiver.setCodecPreferences(it) }
                val offer = createDescription { pc.createOffer(it, MediaConstraints()) }
                setDescription { pc.setLocalDescription(it, offer) }
                // Offers go out once, without trickle ICE. Slow cellular TURN allocations must finish first.
                withTimeoutOrNull(if (relay) 8000 else 1500) { gathered.await() }
                if (closed) return@launch
                val local = pc.localDescription?.description ?: error("Missing video offer")
                val answer = LiveVideoSignal.answer(session.call(peer, "startStream", LiveVideoSignal.offer(local, CAMERAS[camera]), 40000))
                if (closed) return@launch
                setDescription { pc.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, answer)) }
                answeredAt = SystemClock.elapsedRealtime()
                main.removeCallbacks(watchdog); main.postDelayed(watchdog, 1000)
                if (!receiving) report("Waiting for camera video")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = e.message ?: "Camera unavailable"
                report(message)
                disconnect(clearFrame = true)
                if (CarLiveVideoPolicy.isRetryableError(message)) scheduleRetry()
            }
        }
    }

    fun selectCamera(index: Int) {
        if (index == camera || index !in CAMERAS.indices) return
        camera = index; state = null; switchedAt = SystemClock.elapsedRealtime()
        sendCamera()
        onChange()
    }

    /**
     * As in the app's live view: a stream without frames for 5 s starts again (12 s for the initial cellular handshake).
     * A parked device encodes only the camera it started with, so a camera switch freezes the video; then the stream starts
     * again after 2.5 s and asks for the new camera directly.
     */
    private val watchdog: Runnable = Runnable {
        if (closed || connection == null || answeredAt == 0L) return@Runnable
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
        report("Connecting camera")
        start()
    }

    private fun sendCamera() {
        val channel = channel?.takeIf { it.state() == DataChannel.State.OPEN } ?: return
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(LiveVideoSignal.cameraSwitch(CAMERAS[camera]).toByteArray()), false))
    }

    /** The lane overlay needs the device's model and calibration, sent on request over the data channel. */
    private fun requestState() {
        main.removeCallbacks(requestState); main.removeCallbacks(stateTimeout)
        val channel = channel?.takeIf { it.state() == DataChannel.State.OPEN } ?: return
        if (closed) return
        stateRequest++
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(JSONObject().put("type", "inCarState").put("id", stateRequest).toString().toByteArray()), false))
        main.postDelayed(stateTimeout, 2000)
    }

    private fun observer(gathered: CompletableDeferred<Unit>, relay: Boolean) = object : PeerConnection.Observer {
        override fun onSignalingChange(state: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) { if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.complete(Unit) }
        override fun onIceCandidate(candidate: IceCandidate) {
            if (candidate.sdp.contains(" typ relay") || (!relay && candidate.sdp.contains(" typ srflx"))) gathered.complete(Unit)
        }
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
        override fun onAddStream(stream: MediaStream) {}
        override fun onRemoveStream(stream: MediaStream) {}
        override fun onDataChannel(channel: DataChannel) {}
        override fun onRenegotiationNeeded() {}
        override fun onTrack(transceiver: RtpTransceiver) { (transceiver.receiver.track() as? VideoTrack)?.addSink(forward) }
        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            when (state) {
                PeerConnection.PeerConnectionState.DISCONNECTED -> report("Reconnecting camera")
                PeerConnection.PeerConnectionState.FAILED -> {
                    report("Camera connection failed")
                    main.post { disconnect(clearFrame = true); scheduleRetry() }
                }
                PeerConnection.PeerConnectionState.CONNECTED -> if (receiving) report(null)
                else -> {}
            }
        }
    }

    private fun channelObserver(channel: DataChannel) = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previous: Long) {}
        override fun onStateChange() { if (channel.state() == DataChannel.State.OPEN) main.post { sendCamera(); requestState() } }
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
            val message = runCatching { JSONObject(String(bytes)) }.getOrNull() ?: return
            when (message.optString("type")) {
                "disconnect" -> { report(message.optString("data").ifBlank { "Camera stopped" }); main.post { disconnect() } }
                // As in the app: ask again 100 ms after each answer; an answer older than 2 s does not count.
                "inCarState" -> main.post {
                    if (closed || message.optInt("id") != stateRequest) return@post
                    state = message.optJSONObject("state")
                    main.removeCallbacks(stateTimeout); main.removeCallbacks(requestState); main.postDelayed(requestState, 100)
                    onChange()
                }
            }
        }
    }

    private suspend fun createDescription(start: (SdpObserver) -> Unit): SessionDescription = suspendCancellableCoroutine { continuation ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) { if (continuation.isActive) continuation.resume(description) }
            override fun onCreateFailure(error: String?) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException(error ?: "Could not create the video offer")) }
            override fun onSetSuccess() {}
            override fun onSetFailure(error: String?) {}
        })
    }
    private suspend fun setDescription(start: (SdpObserver) -> Unit): Unit = suspendCancellableCoroutine { continuation ->
        start(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) {}
            override fun onCreateFailure(error: String?) {}
            override fun onSetSuccess() { if (continuation.isActive) continuation.resume(Unit) }
            override fun onSetFailure(error: String?) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException(error ?: "Invalid video description")) }
        })
    }

    /** Stop the stream. The status stays for the driving display. */
    private fun disconnect(releaseEgl: Boolean = false, clearFrame: Boolean = false) {
        val pc = connection; val channel = channel; val factory = factory
        connection = null; this.channel = null; this.factory = null; receiving = false; state = null; answeredAt = 0L
        main.removeCallbacks(requestState); main.removeCallbacks(stateTimeout); main.removeCallbacks(watchdog)
        if (clearFrame) (sink as? CarVideoRenderer)?.clearFrame()
        // Closing waits for WebRTC threads. Keep it off the main thread.
        Thread {
            channel?.unregisterObserver(); channel?.dispose()
            pc?.close(); pc?.dispose()
            factory?.dispose()
            if (releaseEgl) egl.release()
        }.start()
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
