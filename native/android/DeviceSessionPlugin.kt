package ai.asius.app

import ai.asius.app.core.BleBond
import ai.asius.app.core.BleLink
import ai.asius.app.core.DeviceRpcException
import ai.asius.app.core.DeviceSession
import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.*
import android.companion.AssociationInfo
import android.companion.AssociationRequest
import android.companion.BluetoothLeDeviceFilter
import android.companion.CompanionDeviceManager
import android.content.IntentSender
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.widget.ArrayAdapter
import com.getcapacitor.*
import com.getcapacitor.annotation.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

@CapacitorPlugin(name = "DeviceSession", permissions = [
    Permission(alias = "bluetooth", strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT]),
    Permission(alias = "legacyBluetooth", strings = [Manifest.permission.ACCESS_FINE_LOCATION])
])
class DeviceSessionPlugin : Plugin() {
    private lateinit var session: DeviceSession
    private var picker: AlertDialog? = null
    private var associating = false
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
            catch (error: DeviceRpcException) {
                // JavaScript matches on the JSON-RPC code (src/device-errors.ts).
                val rpc = JSONObject().put("code", error.code ?: JSONObject.NULL).put("message", error.message).put("data", error.data ?: JSONObject.NULL)
                call.reject(error.message, error.code?.toString(), error, JSObject().put("rpc", JSObject(rpc.toString())))
            }
            catch (error: Exception) { call.reject(error.message ?: "Device session operation failed") }
            catch (error: LinkageError) { call.reject(error.message ?: "This Android version does not support this operation") }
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
            catch (error: LinkageError) { call.reject(error.message ?: "This Android version does not support this operation") }
        }
    }
    private fun connectAddress(call: PluginCall, address: String) = run(call) {
        checkIdentity(call)
        val pairing = call.getBoolean("startPairing", false) == true
        if (pairing) pairAddress(address, call.getString("peer"), isForeignBond(address))
        else session.connectBluetooth(address, call.getString("peer"), false)
    }

    private fun bluetoothAdapter(): BluetoothAdapter =
        context.getSystemService(BluetoothManager::class.java)?.adapter ?: error("Bluetooth is unavailable")

    @SuppressLint("MissingPermission")
    private fun isForeignBond(address: String): Boolean {
        val device = bluetoothAdapter().getRemoteDevice(address)
        val saved = session.snapshot().getJSONObject("bluetoothDevices")
        val addresses = saved.keys().asSequence().map { saved.optString(it) }.asIterable()
        return BleBond.isForeign(device.bondState == BluetoothDevice.BOND_BONDED, addresses, address)
    }

    @SuppressLint("MissingPermission")
    private suspend fun pairAddress(address: String, expected: String?, foreignBondRemains: Boolean): JSONObject {
        bondFirst(address)
        try {
            return session.connectBluetooth(address, expected, true)
        } catch (error: Exception) {
            val device = bluetoothAdapter().getRemoteDevice(address)
            throw BleBond.refinePairingError(error, foreignBondRemains, device.bondState == BluetoothDevice.BOND_BONDED)
        }
    }

    /**
     * Pairing starts the bond from the app before the GATT connection. A device that still holds a
     * key for this phone asks for security on connect; Android shows that request only as an
     * easy-to-miss notification, and the pairing then times out after 30 seconds.
     */
    @SuppressLint("MissingPermission")
    private suspend fun bondFirst(address: String) {
        val device = bluetoothAdapter().getRemoteDevice(address)
        if (device.bondState != BluetoothDevice.BOND_NONE) return
        // The device also has classic Bluetooth. Never fall back to classic createBond(), which can
        // bond over BR/EDR and break LE GATT security. If LE createBond(int) is unavailable or
        // declined by the platform, let the TRANSPORT_LE GATT read trigger LE-only bonding instead.
        val started = runCatching { BluetoothDevice::class.java.getMethod("createBond", Int::class.javaPrimitiveType).invoke(device, BluetoothDevice.TRANSPORT_LE) as Boolean }
            .getOrDefault(false)
        if (!started) return
        withTimeout(65000) {
            withTimeout(5000) { while (device.bondState == BluetoothDevice.BOND_NONE) delay(100) }
            while (device.bondState == BluetoothDevice.BOND_BONDING) delay(200)
        }
        check(device.bondState == BluetoothDevice.BOND_BONDED) { "Bluetooth pairing did not finish. Tap Pair when the phone shows the code. Then press the device button." }
        // Let Android finish saving the new bond keys before connectGatt() starts service discovery.
        delay(300)
    }
    @SuppressLint("MissingPermission")
    private fun pick(call: PluginCall) {
        check(picker == null && !associating) { "The Bluetooth picker is already open" }
        val adapter = bluetoothAdapter()
        check(adapter.isEnabled) { "Turn on Bluetooth" }
        val pairing = call.getBoolean("startPairing", false) == true
        if (pairing && Build.VERSION.SDK_INT >= 33 &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_COMPANION_DEVICE_SETUP) &&
            context.getSystemService(CompanionDeviceManager::class.java) != null
        ) return associate(call)
        val scanner = adapter.bluetoothLeScanner ?: error("Bluetooth scanning is unavailable")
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
        stopScan = { runCatching { scanner.stopScan(callback) }; handler.removeCallbacksAndMessages(null); stopScan = null }
        picker = dialog
        dialog.setOnDismissListener { picker = null; stopScan?.invoke(); if (!resolved) { resolved = true; call.reject("Bluetooth selection cancelled") } }
        dialog.show()
        try { scanner.startScan(services.map { ScanFilter.Builder().setServiceUuid(ParcelUuid(it)).build() }, ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback) }
        catch (error: Exception) { resolved = true; dialog.dismiss(); throw error }
        handler.postDelayed({ stopScan?.invoke(); if (addresses.isEmpty()) dialog.setTitle(if (pairing) "No device in pairing mode. Hold the device button for 3 seconds and try again." else "No saved device found. Check device power.") }, 20000)
    }
    /**
     * Pairing selects the device in the companion device picker. The association lets Android 16+
     * remove a bond that this app install does not own, so Android asks for a fresh comparison.
     */
    @SuppressLint("MissingPermission")
    @androidx.annotation.RequiresApi(33)
    private fun associate(call: PluginCall) {
        val manager = context.getSystemService(CompanionDeviceManager::class.java) ?: error("Bluetooth device selection is unavailable")
        val filter = BluetoothLeDeviceFilter.Builder().setScanFilter(ScanFilter.Builder().setServiceUuid(ParcelUuid(BleLink.PAIRING)).build()).build()
        associating = true
        try {
            manager.associate(AssociationRequest.Builder().addDeviceFilter(filter).build(), context.mainExecutor, object : CompanionDeviceManager.Callback() {
                override fun onAssociationPending(sender: IntentSender) {
                    try { activity.startIntentSenderForResult(sender, 0, null, 0, 0, 0) }
                    catch (error: Exception) { associating = false; call.reject(error.message ?: "Bluetooth selection failed") }
                }
                override fun onAssociationCreated(association: AssociationInfo) {
                    associating = false
                    run(call) {
                        checkIdentity(call)
                        val address = association.deviceMacAddress?.toString()?.uppercase()
                            ?: error("No Bluetooth device was selected")
                        val foreignBondRemains = resetForeignBond(manager, association.id, address)
                        pairAddress(address, call.getString("peer"), foreignBondRemains)
                    }
                }
                override fun onFailure(error: CharSequence?) {
                    associating = false
                    call.reject("Bluetooth selection cancelled")
                }
            })
        } catch (error: Exception) {
            associating = false
            throw error
        }
    }

    @SuppressLint("MissingPermission")
    @androidx.annotation.RequiresApi(BleBond.REMOVE_BOND_API)
    private fun removeCompanionBond(manager: CompanionDeviceManager, association: Int): Boolean =
        manager.removeBond(association)

    /** A bond this app install did not create cannot prove a fresh pairing. Android 16+ can remove it. */
    @SuppressLint("MissingPermission")
    private suspend fun resetForeignBond(manager: CompanionDeviceManager, association: Int, address: String): Boolean {
        val device = bluetoothAdapter().getRemoteDevice(address)
        val saved = session.snapshot().getJSONObject("bluetoothDevices")
        val addresses = saved.keys().asSequence().map { saved.optString(it) }.asIterable()
        return BleBond.resetForeign(
            sdkInt = Build.VERSION.SDK_INT,
            isBonded = { device.bondState == BluetoothDevice.BOND_BONDED },
            savedAddresses = addresses,
            address = address,
            removeBond = { Build.VERSION.SDK_INT >= BleBond.REMOVE_BOND_API && removeCompanionBond(manager, association) },
            waitUntilUnbonded = {
                runCatching {
                    withTimeout(10000) { while (device.bondState != BluetoothDevice.BOND_NONE) delay(100) }
                    true
                }.getOrDefault(device.bondState == BluetoothDevice.BOND_NONE)
            },
        )
    }

    override fun handleOnDestroy() {
        picker?.dismiss()
        stopScan?.invoke()
        if (session.listener === eventSink) session.listener = null
        // The native session belongs to the app process, not this WebView.
    }
}
