package ai.asius.app

import android.Manifest
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiNetworkSpecifier
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketAddress
import kotlin.concurrent.thread
import kotlinx.coroutines.*

/** Request a device-local network without routing the app's internet traffic through it. */
@CapacitorPlugin(name = "LocalVideoWifi", permissions = [
    Permission(alias = "nearbyWifi", strings = [Manifest.permission.NEARBY_WIFI_DEVICES]),
    Permission(alias = "legacyWifi", strings = [Manifest.permission.ACCESS_FINE_LOCATION])
])
class LocalVideoWifiPlugin : Plugin() {
    private val handler = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var routing = false
    private var releaseConnection: (() -> Unit)? = null
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var pending: PluginCall? = null
    private var session: String? = null
    private var deadline: Runnable? = null
    private var localNetwork: Network? = null
    private val forwards = mutableListOf<VideoDatagrams>()
    private val cancelled = linkedSetOf<String>()
    private val manager get() = context.getSystemService(ConnectivityManager::class.java) ?: error("Network service is unavailable")

    @PluginMethod fun connect(call: PluginCall) { handler.post {
        if (Build.VERSION.SDK_INT < 29) { call.reject("Local video Wi-Fi requires Android 10 or later."); return@post }
        if (releaseConnection != null || callback != null) { call.reject("Local video Wi-Fi is already starting"); return@post }
        session = call.getString("session")
        pending = call
        releaseConnection = ai.asius.app.core.DeviceSession.get(context).holdConnection()
        deadline = Runnable { release("Local video Wi-Fi approval timed out") }
        handler.postDelayed(deadline!!, 60000)
        val permission = if (Build.VERSION.SDK_INT >= 33) "nearbyWifi" else "legacyWifi"
        if (getPermissionState(permission) != PermissionState.GRANTED) requestPermissionForAlias(permission, call, "wifiPermission")
        else wifiPermission(call)
    } }

    @PermissionCallback private fun wifiPermission(call: PluginCall) {
        val permission = if (Build.VERSION.SDK_INT >= 33) "nearbyWifi" else "legacyWifi"
        if (getPermissionState(permission) != PermissionState.GRANTED) { handler.post { if (pending === call) release("Allow Nearby Wi-Fi permission to view local video.") }; return }
        handler.post {
            if (Build.VERSION.SDK_INT < 29) {
                if (pending === call) release("Local video Wi-Fi requires Android 10 or later.")
                else { releaseConnection?.invoke(); releaseConnection = null; call.reject("Local video Wi-Fi requires Android 10 or later.") }
                return@post
            }
            try {
                check(call.getString("session") !in cancelled) { "Local video closed" }
                check(callback == null) { "A local video Wi-Fi connection is already open" }
                val ssid = call.getString("ssid") ?: error("Missing device Wi-Fi name")
                val password = call.getString("password") ?: error("Missing device Wi-Fi password")
                val id = call.getString("session") ?: error("Missing video session")
                check(ssid.startsWith("Asius-Live-") && ssid.length <= 32 && password.length in 8..63) { "Invalid device Wi-Fi configuration" }
                val specifier = WifiNetworkSpecifier.Builder().setSsid(ssid).setWpa2Passphrase(password).build()
                val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).setNetworkSpecifier(specifier).build()
                session = id
                pending = call
                val listener = object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        context.getSystemService(ConnectivityManager::class.java)?.getLinkProperties(network)?.let { onLinkPropertiesChanged(network, it) }
                    }
                    override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
                        handler.post {
                            if (callback !== this || pending == null) return@post
                            val address = properties.linkAddresses.firstOrNull { it.address.hostAddress?.startsWith("192.168.43.") == true } ?: return@post
                            localNetwork = network
                            deadline?.let { handler.removeCallbacks(it) }; deadline = null
                            // Keep the process on its normal internet connection.
                            pending?.resolve(JSObject().put("address", address.address.hostAddress))
                            pending = null
                            releaseConnection?.invoke(); releaseConnection = null
                            notifyListeners("state", JSObject().put("session", id).put("connected", true))
                        }
                    }
                    override fun onUnavailable() { handler.post { if (callback === this) release("Device Wi-Fi was not connected. Approve the Wi-Fi prompt and try again.") } }
                    override fun onLost(network: Network) { handler.post { if (callback === this) release("Local video Wi-Fi disconnected") } }
                }
                callback = listener
                deadline?.let { handler.removeCallbacks(it) }
                deadline = Runnable { if (callback === listener) release("Local video Wi-Fi timed out. Keep the phone near the device.") }
                handler.postDelayed(deadline!!, 60000)
                manager.requestNetwork(request, listener)
            } catch (error: Exception) {
                if (pending === call) release(error.message ?: "Local video Wi-Fi failed")
                else { releaseConnection?.invoke(); releaseConnection = null; call.reject(error.message ?: "Local video Wi-Fi failed") }
            } catch (error: LinkageError) {
                if (pending === call) release(error.message ?: "This Android version does not support local video Wi-Fi")
                else { releaseConnection?.invoke(); releaseConnection = null; call.reject(error.message ?: "This Android version does not support local video Wi-Fi") }
            }
        }
    }

    @PluginMethod fun disconnect(call: PluginCall) { handler.post {
        call.getString("session")?.let { cancelled.add(it) }
        if (cancelled.size > 64) cancelled.remove(cancelled.first())
        if (call.getString("session") == session) release("Local video closed")
        call.resolve()
    } }

    @PluginMethod fun routeAnswer(call: PluginCall) { scope.launch {
        val created = mutableListOf<VideoDatagrams>()
        if (routing) { call.reject("Local video routing is already starting"); return@launch }
        routing = true
        try {
            val id = call.getString("session")
            check(id == session && session != null) { "Local video closed" }
            val network = localNetwork ?: error("Device Wi-Fi is not connected")
            val sdp = call.getString("sdp") ?: error("Missing video answer")
            check(sdp.length <= 65536) { "Invalid local video answer" }
            val result = withContext(Dispatchers.IO) {
                sdp.split("\r\n").mapNotNull { line ->
                    if (!line.startsWith("a=candidate:")) return@mapNotNull line
                    val parts = line.split(' ').toMutableList()
                    if (parts.size < 8 || parts[1] != "1" || !parts[2].equals("udp", true) || parts[4] != "192.168.43.1") return@mapNotNull null
                    val port = parts[5].toIntOrNull() ?: error("Invalid video port")
                    check(port in 1024..65535 && created.size < 4) { "Invalid video port" }
                    val forward = VideoDatagrams(network, port)
                    created.add(forward)
                    parts[4] = "127.0.0.1"
                    parts[5] = forward.port.toString()
                    parts.joinToString(" ")
                }.joinToString("\r\n")
            }
            check(id == session && network == localNetwork) { "Local video closed" }
            check(created.isNotEmpty()) { "Device did not offer a local video connection" }
            forwards.forEach { it.close() }
            forwards.clear()
            forwards.addAll(created)
            call.resolve(JSObject().put("sdp", result))
        } catch (error: Exception) {
            created.forEach { it.close() }
            val message = if (error.message?.contains("EPERM") == true)
                "The VPN blocks device Wi-Fi. Allow local network access or pause the VPN, then retry."
                else error.message ?: "Local video routing failed"
            call.reject(message)
        } catch (error: LinkageError) {
            created.forEach { it.close() }
            call.reject(error.message ?: "This Android version does not support local video routing")
        } finally { routing = false }
    } }

    private fun release(reason: String) {
        releaseConnection?.invoke(); releaseConnection = null
        forwards.forEach { it.close() }; forwards.clear()
        localNetwork = null
        deadline?.let { handler.removeCallbacks(it) }; deadline = null
        val old = callback; callback = null
        if (old != null) try { context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(old) } catch (_: RuntimeException) {}
        pending?.reject(reason); pending = null
        session?.let { notifyListeners("state", JSObject().put("session", it).put("connected", false).put("error", reason)) }
        session = null
    }

    override fun handleOnDestroy() { handler.post { release("Local video closed"); scope.cancel() } }
}

/** Forward encrypted WebRTC datagrams on the app-owned Wi-Fi network.
 * WebView only enumerates internet interfaces. A loopback endpoint avoids binding
 * the whole app to the device and leaves cellular/normal Wi-Fi traffic untouched.
 * DTLS authentication and media encryption still run directly between both peers.
 */
private class VideoDatagrams(network: Network, remotePort: Int) {
    private val local = DatagramSocket(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
    private val remote = DatagramSocket(null)
    @Volatile private var peer: SocketAddress? = null
    val port get() = local.localPort

    init {
        try {
            local.receiveBufferSize = 1024 * 1024
            local.sendBufferSize = 1024 * 1024
            remote.receiveBufferSize = 1024 * 1024
            remote.sendBufferSize = 1024 * 1024
            network.bindSocket(remote)
            remote.connect(InetAddress.getByName("192.168.43.1"), remotePort)
            thread(name = "Asius video upload", isDaemon = true) {
                val packet = DatagramPacket(ByteArray(65535), 65535)
                try {
                    while (!local.isClosed) {
                        packet.length = packet.data.size
                        local.receive(packet)
                        // The first ICE packet selects this session's WebView endpoint.
                        if (peer == null) peer = packet.socketAddress
                        if (peer == packet.socketAddress) remote.send(DatagramPacket(packet.data, packet.length))
                    }
                } catch (_: Exception) { close() }
            }
            thread(name = "Asius video download", isDaemon = true) {
                val packet = DatagramPacket(ByteArray(65535), 65535)
                try {
                    while (!remote.isClosed) {
                        packet.length = packet.data.size
                        remote.receive(packet)
                        peer?.let { local.send(DatagramPacket(packet.data, packet.length, it)) }
                    }
                } catch (_: Exception) { close() }
            }
        } catch (error: Exception) { close(); throw error }
    }
    fun close() { local.close(); remote.close() }
}
