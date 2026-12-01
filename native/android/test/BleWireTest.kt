package ai.asius.app.core

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class BleWireTest {
    @Test fun sharedWireFixturesAndMalformedPackets() {
        val fixtures = JSONArray(javaClass.getResource("/ble-wire.json")!!.readText())
        for (i in 0 until fixtures.length()) {
            val fixture = fixtures.getJSONObject(i)
            val bytes = fixture.getString("hex").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            assertArrayEquals(bytes, BleWire.encode(fixture.getString("text")))
            assertArrayEquals(bytes, BleWire.encode(BleWire.decode(bytes)))
            if ((bytes[0].toInt() and 255) != 0xa7) continue
            val minimum = if (bytes[1].toInt() == 3) 134 else bytes.size
            for (length in 0 until minimum) assertThrows(Exception::class.java) { BleWire.decode(bytes.copyOf(length)) }
            if (bytes[1].toInt() != 3) assertThrows(Exception::class.java) { BleWire.decode(bytes + byteArrayOf(0)) }
            assertThrows(Exception::class.java) { BleWire.decode(fixture.getString("text").toByteArray()) }
        }
    }
}
