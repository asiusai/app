package ai.asius.app

import ai.asius.app.core.BleLink
import ai.asius.app.core.DeviceSession
import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.bluetooth.BluetoothManager
import android.bluetooth.le.*
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.widget.ArrayAdapter
import com.getcapacitor.*
import com.getcapacitor.annotation.*
import kotlinx.coroutines.launch
import org.json.JSONObject

@CapacitorPlugin(name = "DeviceSession", permissions = [
    Permission(alias = "bluetooth", strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT]),
    Permission(alias = "legacyBluetooth", strings = [Manifest.permission.ACCESS_FINE_LOCATION])
])
class DeviceSessionPlugin : Plugin() {
    private lateinit var session: DeviceSession
    private var picker: AlertDialog? = null
    private var stopScan: (() -> Unit)? = null
    private var eventSink: ((JSONObject) -> Unit)? = null
    override fun load() {
        session = DeviceSession.get(context)
        eventSink = { data -> notifyListeners("session", JSObject(data.toString())) }
        session.listener = eventSink
    }
    private fun run(call: PluginCall, operation: suspend () -> JSONObject?) {
        session.scope.launch {
            try { val result = operation(); if (result == null) call.resolve() else call.resolve(JSObject(result.toString())) }
            catch (error: Exception) { call.reject(error.message ?: "Device session operation failed") }
        }
    }
    private fun checkIdentity(call: PluginCall) {
        check(call.getString("identity") == session.publicKey) { "The app identity changed. Reload this screen." }
    }
    @PluginMethod fun hasIdentity(call: PluginCall) = run(call) { JSONObject().put("exists", session.hasIdentity()) }
    @PluginMethod fun initialize(call: PluginCall) = run(call) { session.initialize(call.getBoolean("reset", false) == true, call.getObject("serverUrls")) }
    @PluginMethod fun snapshot(call: PluginCall) = run(call) { checkIdentity(call); session.snapshot() }
    @PluginMethod fun configure(call: PluginCall) = run(call) { checkIdentity(call); session.configure(call.getObject("options") ?: JSONObject()); null }
    @PluginMethod fun persist(call: PluginCall) = run(call) { checkIdentity(call); session.updatePeers(call.getObject("peers") ?: JSONObject()); null }
    @PluginMethod fun connect(call: PluginCall) = run(call) { checkIdentity(call); session.connect(call.getString("url") ?: "wss://api.asius.ai"); null }
    @PluginMethod fun relayRoom(call: PluginCall) = run(call) {
        checkIdentity(call)
        val peer = call.getString("peer") ?: error("Room identity is required")
        if (call.getBoolean("close") == true) session.closeRelayRoom(peer)
        else session.openRelayRoom(peer, call.getString("invitation"), call.getBoolean("handoff") == true)
        null
    }
    @PluginMethod fun send(call: PluginCall) = run(call) {
        checkIdentity(call)
        JSONObject().put("sent", session.send(call.getString("peer") ?: "", call.getString("text") ?: "", call.getString("preferred")))
    }
    @PluginMethod fun request(call: PluginCall) = run(call) {
        checkIdentity(call)
        JSONObject().put("result", session.call(call.getString("peer") ?: "", call.getString("method") ?: "", call.data.opt("params"), call.getInt("timeout", 10000)!!.toLong()) ?: JSONObject.NULL)
    }
    @PluginMethod fun authenticatedRequest(call: PluginCall) = run(call) {
        checkIdentity(call)
        session.authenticatedRequest(call.getString("service") ?: "", call.getString("path") ?: "", call.getString("method") ?: "GET", call.getString("body"), call.getString("storageOrigin"))
    }
    @PluginMethod fun unwrapRecordingKey(call: PluginCall) = run(call) {
        checkIdentity(call)
        JSONObject().put("key", android.util.Base64.encodeToString(session.unwrapRecordingKey(call.getObject("document") ?: JSONObject(), call.getString("keyId") ?: ""), android.util.Base64.NO_WRAP))
    }
    @PluginMethod fun pair(call: PluginCall) = run(call) { checkIdentity(call); JSONObject().put("peer", session.pair(call.getString("token") ?: "")) }
    @PluginMethod fun cancelPair(call: PluginCall) = run(call) { checkIdentity(call); session.cancelPair(call.getString("peer") ?: ""); null }
    @PluginMethod fun forget(call: PluginCall) = run(call) { checkIdentity(call); session.forget(call.getString("peer") ?: ""); null }
    @PluginMethod fun close(call: PluginCall) = run(call) { checkIdentity(call); session.close(call.getString("kind")); null }
    @PluginMethod fun connectBluetooth(call: PluginCall) {
        val permission = if (Build.VERSION.SDK_INT >= 31) "bluetooth" else "legacyBluetooth"
        if (getPermissionState(permission) != PermissionState.GRANTED) requestPermissionForAlias(permission, call, "bluetoothPermission")
        else bluetoothPermission(call)
    }
    @PermissionCallback private fun bluetoothPermission(call: PluginCall) {
        val permission = if (Build.VERSION.SDK_INT >= 31) "bluetooth" else "legacyBluetooth"
        if (getPermissionState(permission) != PermissionState.GRANTED) { call.reject("Allow Nearby devices permission to connect Bluetooth."); return }
        activity.runOnUiThread {
            try {
                checkIdentity(call)
                if (call.getBoolean("pick", false) == true) pick(call)
                else {
                    val peer = call.getString("peer") ?: ""
                    val address = session.snapshot().getJSONObject("bluetoothDevices").optString(peer)
                    check(address.isNotEmpty()) { "No saved Bluetooth device. Select it again." }
                    connectAddress(call, address)
                }
            } catch (error: Exception) { call.reject(error.message ?: "Bluetooth failed") }
        }
    }
    private fun connectAddress(call: PluginCall, address: String) = run(call) {
        checkIdentity(call)
        session.connectBluetooth(address, call.getString("peer"), call.getBoolean("startPairing", false) == true)
    }
    @SuppressLint("MissingPermission")
    private fun pick(call: PluginCall) {
        check(picker == null) { "The Bluetooth picker is already open" }
        val adapter = context.getSystemService(BluetoothManager::class.java).adapter
        check(adapter?.isEnabled == true) { "Turn on Bluetooth" }
        val scanner = adapter.bluetoothLeScanner ?: error("Bluetooth scanning is unavailable")
        val pairing = call.getBoolean("startPairing", false) == true
        val services = if (pairing) listOf(BleLink.PAIRING) else listOf(BleLink.SERVICE, BleLink.PAIRING)
        val addresses = mutableListOf<String>()
        val labels = ArrayAdapter<String>(activity, android.R.layout.simple_list_item_1)
        var resolved = false
        val handler = Handler(Looper.getMainLooper())
        val dialog = AlertDialog.Builder(activity).setTitle("Select your Asius device").setAdapter(labels) { _, index ->
            resolved = true; stopScan?.invoke(); connectAddress(call, addresses[index])
        }.setNegativeButton("Cancel") { _, _ -> }.create()
        val callback = object : ScanCallback() {
            override fun onScanResult(type: Int, result: ScanResult) { handler.post {
                if (result.scanRecord?.serviceUuids?.any { it.uuid in services } != true) return@post
                val address = result.device.address
                if (!resolved && dialog.isShowing && address !in addresses) { addresses.add(address); labels.add(result.scanRecord?.deviceName ?: result.device.name ?: "Asius device"); labels.notifyDataSetChanged() }
            } }
            override fun onScanFailed(code: Int) { handler.post { if (!resolved) { resolved = true; call.reject("Bluetooth scan failed ($code)"); dialog.dismiss() } } }
        }
        stopScan = { scanner.stopScan(callback); handler.removeCallbacksAndMessages(null); stopScan = null }
        picker = dialog
        dialog.setOnDismissListener { picker = null; stopScan?.invoke(); if (!resolved) { resolved = true; call.reject("Bluetooth selection cancelled") } }
        dialog.show()
        try { scanner.startScan(services.map { ScanFilter.Builder().setServiceUuid(ParcelUuid(it)).build() }, ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback) }
        catch (error: Exception) { resolved = true; dialog.dismiss(); throw error }
        handler.postDelayed({ stopScan?.invoke(); if (addresses.isEmpty()) dialog.setTitle(if (pairing) "No device in pairing mode. Enable pairing and try again." else "No saved device found. Check device power.") }, 20000)
    }
    override fun handleOnDestroy() {
        picker?.dismiss()
        stopScan?.invoke()
        if (session.listener === eventSink) session.listener = null
        // The native session belongs to the app process, not this WebView.
    }
}
