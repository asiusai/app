package ai.asius.app.core

import android.annotation.SuppressLint
import android.bluetooth.*
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

/** One GATT connection. All ATT operations and whole messages are serialized. */
@SuppressLint("MissingPermission")
class BleLink(private val context: Context, private val receive: (String) -> Unit, private val disconnected: () -> Unit) {
    companion object {
        val SERVICE: UUID = UUID.fromString("84a48ccf-5c26-56f7-91b8-5c39abd40cb9")
        val PAIRING: UUID = UUID.fromString("49898f6f-f19b-51a5-bbf6-9e41be3161a9")
        val RX: UUID = UUID.fromString("756e901e-4d8e-53ca-a196-41927498a27d")
        val TX: UUID = UUID.fromString("6871393b-21dc-5830-b5b1-0debe5fd29c8")
        val STATUS: UUID = UUID.fromString("0673914b-aee6-53b5-bb41-53674b7f9510")
        val CCC: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
    }
    var peer = ""; private set
    var name = ""; private set
    var address = ""; private set
    @Volatile var connected = false; private set
    private var frameBytes = 20
    private var mtuBytes = 20
    @Volatile private var gatt: BluetoothGatt? = null
    private val ready = CompletableDeferred<Unit>()
    @Volatile private var hello = CompletableDeferred<JSONObject>()
    @Volatile private var pending: BleOperation? = null
    private val serviceRevision = AtomicInteger()
    private val operations = Mutex()
    private val writes = Mutex()
    private val assembler = BleFrames.Assembler()
    private val openedAt = SystemClock.elapsedRealtime()
    private var phase = "connect"
    private fun phase(value: String) {
        phase = value
        Log.d("AsiusBluetooth", "$value after ${SystemClock.elapsedRealtime() - openedAt} ms")
    }

    private fun complete(kind: BleOperation.Kind, id: UUID?, status: Int, bytes: ByteArray = byteArrayOf()) {
        val operation = pending ?: return
        if (operation.complete(kind, id, status, bytes) && status != BluetoothGatt.GATT_SUCCESS) {
            Log.w("AsiusBluetooth", "$phase failed, GATT status $status")
        }
    }
    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(connection: BluetoothGatt, status: Int, state: Int) {
            if (connection !== gatt) return
            if (state == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                ready.complete(Unit)
            } else if (state == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                val error = BleGattStatusException(status, "Bluetooth disconnected ($status)")
                ready.completeExceptionally(error); pending?.result?.completeExceptionally(error); hello.completeExceptionally(error)
                connected = false; gatt = null; connection.close(); disconnected()
            }
        }
        override fun onMtuChanged(connection: BluetoothGatt, mtu: Int, status: Int) {
            if (connection === gatt) { if (status == BluetoothGatt.GATT_SUCCESS) mtuBytes = (mtu - 3).coerceIn(20, 180); complete(BleOperation.Kind.MTU, null, status) }
        }
        override fun onServicesDiscovered(connection: BluetoothGatt, status: Int) {
            if (connection === gatt) {
                complete(BleOperation.Kind.SERVICES, null, status)
            }
        }
        override fun onServiceChanged(connection: BluetoothGatt) {
            if (connection !== gatt) return
            serviceRevision.incrementAndGet()
            Log.d("AsiusBluetooth", "Services changed; discarding cached handles")
            hello.completeExceptionally(IllegalStateException("Bluetooth services changed"))
            // During setup, rediscover on this link after the pending ATT operation.
            // An established session must authenticate again on a fresh link.
            if (connected) { close(); disconnected() }
        }
        @Deprecated("Used on Android before API 33")
        override fun onCharacteristicRead(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
            if (Build.VERSION.SDK_INT < 33 && connection === gatt) complete(BleOperation.Kind.READ, characteristic.uuid, status, characteristic.value ?: byteArrayOf())
        }
        override fun onCharacteristicRead(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) { if (connection === gatt) complete(BleOperation.Kind.READ, characteristic.uuid, status, value) }
        override fun onCharacteristicWrite(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) { if (connection === gatt) complete(BleOperation.Kind.WRITE, characteristic.uuid, status) }
        override fun onDescriptorWrite(connection: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) { if (connection === gatt) complete(BleOperation.Kind.DESCRIPTOR, descriptor.uuid, status) }
        @Deprecated("Used on Android before API 33")
        override fun onCharacteristicChanged(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT < 33 && connection === gatt) notification(characteristic.value ?: byteArrayOf())
        }
        override fun onCharacteristicChanged(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) { if (connection === gatt) notification(value) }
    }
    private fun notification(bytes: ByteArray) {
        try {
            val message = synchronized(assembler) { assembler.feed(bytes) } ?: return
            val text = BleWire.decode(message)
            val body = JSONObject(text)
            if (body.optString("type") == "hello") hello.complete(body) else receive(text)
        } catch (error: Exception) { hello.completeExceptionally(error) }
    }
    private suspend fun operation(kind: BleOperation.Kind, id: UUID? = null, timeout: Long = 15000, retryBusy: Boolean = false, start: (BluetoothGatt) -> Boolean): ByteArray = operations.withLock {
        val connection = gatt ?: error("Bluetooth connection closed")
        val operation = BleOperation(kind, id)
        val result = operation.result
        pending = operation
        try {
            withTimeout(timeout) {
                var retries = 0
                // A rejected write was not queued. Another GATT client can briefly
                // occupy the shared radio even while our own queue is serialized.
                while (!start(connection)) {
                    check(retryBusy && retries++ < 40 && gatt === connection) { "Bluetooth is busy. Retry the connection." }
                    delay(25)
                }
                result.await()
            }
        } finally { if (pending === operation) pending = null }
    }
    private fun characteristic(id: UUID) = gatt?.getService(SERVICE)?.getCharacteristic(id) ?: error("The device does not provide the Asius Bluetooth service")

    private fun refreshServiceCache() {
        val connection = gatt ?: error("Bluetooth connection closed")
        // Android exposes no public cache invalidation API. Only recover a missing
        // service on a saved bond; retain all identity and link-security checks.
        val refreshed = runCatching { BluetoothGatt::class.java.getMethod("refresh").invoke(connection) == true }.getOrDefault(false)
        check(refreshed) { "Android has outdated Bluetooth services. Turn Bluetooth off and on, then retry." }
        Log.i("AsiusBluetooth", "Refreshing incomplete service cache")
    }

    suspend fun open(deviceAddress: String, pairing: Boolean, known: (String) -> Boolean, expectedPeer: String?) {
        address = deviceAddress
        val manager = context.getSystemService(BluetoothManager::class.java)
        val adapter = manager.adapter ?: error("Bluetooth is unavailable")
        check(adapter.isEnabled) { "Turn on Bluetooth" }
        val device = adapter.getRemoteDevice(address)
        gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        withTimeout(15000) { ready.await() }
        // A bonded Android client can return cached handles before encryption
        // delivers Service Changed. Refresh on the same connection, without a
        // disconnect and the periodic reconnect delay.
        repeat(3) { attempt ->
            val revision = serviceRevision.get()
            hello = CompletableDeferred()
            try {
                phase("services")
                operation(BleOperation.Kind.SERVICES) { it.discoverServices() }
                if (gatt?.getService(SERVICE) == null && device.bondState == BluetoothDevice.BOND_BONDED && attempt < 2) {
                    // Encryption can deliver Service Changed after cached discovery.
                    // Keep the link open long enough to receive it.
                    if (attempt == 1) refreshServiceCache()
                    delay(1500)
                    return@repeat
                }
                phase("identity")
                val status = JSONObject(String(operation(BleOperation.Kind.READ, STATUS) { it.readCharacteristic(characteristic(STATUS)) }))
                check(status.getInt("v") == Protocols.BLUETOOTH && status.has("pairingMode")) { "Update the device Bluetooth software" }
                peer = status.getString("publicKey")
                check(runCatching { SessionCrypto.unbase58(peer) }.isSuccess) { "Device identity is unavailable. Check device setup before pairing." }
                if (!expectedPeer.isNullOrEmpty()) check(peer == expectedPeer) { "Selected Bluetooth device does not match this device" }
                check(known(peer) || (pairing && status.getBoolean("pairingMode"))) { "Device pairing mode is off. Hold the device button for 3 seconds until the lights blink blue." }
                val startBond = device.bondState == BluetoothDevice.BOND_NONE && status.getBoolean("pairingMode")
                if (startBond) check(device.createBond()) { "Could not open the system Bluetooth pairing prompt" }
                if (startBond || device.bondState == BluetoothDevice.BOND_BONDING) {
                    withTimeout(65000) {
                        delay(500)
                        while (device.bondState == BluetoothDevice.BOND_BONDING) {
                            check(gatt != null) { "Bluetooth connection closed" }
                            delay(200)
                        }
                        check(device.bondState == BluetoothDevice.BOND_BONDED) { "Approve the system Bluetooth pairing prompt" }
                    }
                }
                phase("link security")
                val secured = operation(BleOperation.Kind.READ, RX, timeout = 65000) { it.readCharacteristic(characteristic(RX)) }
                check(secured.contentEquals(byteArrayOf(1))) { "Invalid Bluetooth security status" }
                check(revision == serviceRevision.get()) { "Bluetooth services changed" }
                phase("MTU")
                operation(BleOperation.Kind.MTU) { it.requestMtu(185) }
                // Request after encryption; Android's initial parameter update
                // can overwrite a request made immediately on connection.
                gatt?.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                check(gatt?.setCharacteristicNotification(characteristic(TX), true) == true)
                val descriptor = characteristic(TX).getDescriptor(CCC) ?: error("Bluetooth notification descriptor is missing")
                phase("notifications")
                operation(BleOperation.Kind.DESCRIPTOR, CCC, timeout = 65000) {
                    if (Build.VERSION.SDK_INT >= 33) it.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS
                    else { descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE; it.writeDescriptor(descriptor) }
                }
                check(revision == serviceRevision.get()) { "Bluetooth services changed" }
                phase("hello")
                send(JSONObject().put("type", "hello").put("v", Protocols.BLUETOOTH).put("maxFrameBytes", mtuBytes).toString(), true)
                val response = withTimeout(10000) { hello.await() }
                check(response.getInt("v") == Protocols.BLUETOOTH && response.getString("publicKey") == peer && response.getString("deviceType").startsWith(Protocols.DEVICE_TYPE_PREFIX)) { "Invalid Bluetooth device identity" }
                check(revision == serviceRevision.get()) { "Bluetooth services changed" }
                name = response.optString("name", "Asius v0")
                frameBytes = minOf(mtuBytes, response.getInt("maxFrameBytes")).also { require(it >= 7) }
                connected = true
                phase("link ready")
                return
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException || gatt == null || attempt == 2) throw error
                val transientGattError = error is BleGattStatusException && error.status == 133
                if (revision == serviceRevision.get() && !transientGattError) throw error
                if (transientGattError) {
                    phase("retry GATT 133")
                    delay(400)
                } else {
                    phase("refresh services")
                }
            }
        }
    }

    suspend fun send(text: String, initial: Boolean = false) = writes.withLock {
        for (frame in BleFrames.encode(BleWire.encode(text), frameBytes)) {
            operation(BleOperation.Kind.WRITE, RX, timeout = if (initial) 65000 else 15000, retryBusy = true) {
                val rx = characteristic(RX)
                val type = if (initial) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                if (Build.VERSION.SDK_INT >= 33) it.writeCharacteristic(rx, frame, type) == BluetoothStatusCodes.SUCCESS
                else { rx.writeType = type; rx.value = frame; it.writeCharacteristic(rx) }
            }
        }
    }
    fun close() {
        connected = false
        val connection = gatt; gatt = null
        pending?.result?.completeExceptionally(IllegalStateException("Bluetooth connection closed"))
        ready.cancel(); hello.cancel()
        connection?.disconnect(); connection?.close()
    }
}
