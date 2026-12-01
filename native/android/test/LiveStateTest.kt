package ai.asius.app.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LiveStateTest {
    private fun fixture() = JSONObject(javaClass.getResource("/live-state.json")!!.readText())
    @Test fun reconstructsPythonBatches() {
        val fixture = fixture(); val decoder = LiveStateDecoder()
        val frames = fixture.getJSONArray("frames"); val states = fixture.getJSONArray("states")
        for (i in 0 until frames.length()) assertEquals(SessionCrypto.canonical(states.getJSONObject(i)), SessionCrypto.canonical(decoder.receive("peer", "bluetooth", frames.getJSONObject(i))!!))
    }
    @Test fun lostBatchAndLateTransportCannotRollback() {
        val frames = fixture().getJSONArray("frames"); val decoder = LiveStateDecoder()
        assertNotNull(decoder.receive("peer", "bluetooth", frames.getJSONObject(0)))
        assertNull(decoder.receive("peer", "bluetooth", frames.getJSONObject(2)))
        assertNotNull(decoder.receive("peer", "bluetooth", frames.getJSONObject(3)))
        assertNull(decoder.receive("peer", "web", frames.getJSONObject(0)))
        assertNull(decoder.receive("peer", "bluetooth", frames.getJSONObject(3)))
    }
}
