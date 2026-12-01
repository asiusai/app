package ai.asius.app.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StatusStreamTest {
    private fun fixture() = JSONObject(javaClass.getResource("/status.json")!!.readText())
    @Test fun pythonStatusRejectsForgeryReplayAndExpiredKeys() {
        val f = fixture(); val first = f.getJSONObject("first")
        val stream = StatusStream(f.getJSONObject("installation"), 0)
        assertThrows(Exception::class.java) { stream.receive(JSONObject(first.toString()).put("n", 500), 0) }
        assertEquals(1, JSONObject(stream.receive(first, 0)).getJSONObject("payload").getJSONObject("changes").getInt("speed"))
        assertThrows(Exception::class.java) { stream.receive(first, 0) }
        assertEquals(2, JSONObject(stream.receive(f.getJSONObject("second"), 0)).getJSONObject("payload").getJSONObject("changes").getInt("speed"))
        val wrong = JSONObject(f.getJSONObject("installation").toString()).put("mac", f.getJSONObject("late").getString("mac"))
        assertThrows(Exception::class.java) { StatusStream(wrong, 0).receive(first, 0) }
        assertThrows(Exception::class.java) { StatusStream(f.getJSONObject("installation"), 0).receive(first, 86400000) }
        val rotated = StatusStream(f.getJSONObject("replacement"), 0)
        assertThrows(Exception::class.java) { rotated.receive(first, 0) }
        assertEquals(3, JSONObject(rotated.receive(f.getJSONObject("third"), 0)).getJSONObject("payload").getJSONObject("changes").getInt("speed"))
    }
    @Test fun sessionConsumesKeysWithoutExposingThemToTheBridge() {
        val f = fixture(); val alice = SessionCrypto(SessionCrypto.random(64)); val bob = SessionCrypto(SessionCrypto.random(64))
        val a = SecureSession(alice, "web"); val b = SecureSession(bob, "web")
        a.receive(b.receive(a.begin(bob.publicKey)).reply!!); b.receive(a.encrypt(bob.publicKey, "{}"))
        assertNull(a.receive(b.encrypt(alice.publicKey, f.getJSONObject("installation").toString())).text)
        val baseline = a.receive(b.encrypt(alice.publicKey, f.getJSONObject("late").toString())).text!!
        assertEquals("liveState", JSONObject(baseline).getString("name"))
        assertFalse(baseline.contains(f.getJSONObject("late").getString("key")))
        a.forget(bob.publicKey)
        assertThrows(Exception::class.java) { a.receive(JSONObject(f.getJSONObject("first").toString()).put("from", bob.publicKey)) }
    }
}
