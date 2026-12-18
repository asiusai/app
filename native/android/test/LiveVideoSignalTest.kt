package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LiveVideoSignalTest {
    @Test fun mdnsCandidatesAreRemovedAndNamesHidden() {
        val sdp = listOf(
            "v=0",
            "a=candidate:1 1 udp 2122260223 4f3c9d1e-1111-2222.local 51000 typ host",
            "a=candidate:2 1 udp 1686052607 203.0.113.5 51000 typ srflx raddr 4f3c9d1e-1111-2222.local rport 51000",
            "c=IN IP4 0.0.0.0",
        ).joinToString("\n")
        assertEquals(
            listOf("v=0", "a=candidate:2 1 udp 1686052607 203.0.113.5 51000 typ srflx raddr 0.0.0.0 rport 51000", "c=IN IP4 0.0.0.0").joinToString("\r\n"),
            LiveVideoSignal.stripMdnsCandidates(sdp),
        )
    }
    @Test fun iceServersNeedTheInternetModeAndFreshCredentials() {
        val result = JSONObject().put("mode", "internet").put("expiresAt", 2000.0).put("iceServers", JSONArray()
            .put(JSONObject().put("urls", "stun:stun.example:3478"))
            .put(JSONObject().put("urls", JSONArray().put("turn:turn.example:3478").put("turns:turn.example:5349")).put("username", "u").put("credential", "c")))
        val servers = LiveVideoSignal.iceServers(result, now = 1000)
        assertEquals(listOf("stun:stun.example:3478"), servers[0].urls)
        assertNull(servers[0].username)
        assertEquals(LiveIceServer(listOf("turn:turn.example:3478", "turns:turn.example:5349"), "u", "c"), servers[1])
        assertEquals("Video credentials expired. Check the device clock and retry.", runCatching { LiveVideoSignal.iceServers(result, now = 3000) }.exceptionOrNull()?.message)
        assertEquals("Device has no internet", runCatching { LiveVideoSignal.iceServers(JSONObject().put("mode", "unavailable").put("error", "Device has no internet")) }.exceptionOrNull()?.message)
        assertTrue(runCatching { LiveVideoSignal.iceServers(JSONObject().put("mode", "internet").put("expiresAt", 2000.0).put("iceServers", JSONArray()), now = 1000) }.isFailure)
    }
    @Test fun offerAsksForOneInCarCamera() {
        val offer = LiveVideoSignal.offer("v=0\na=candidate:1 1 udp 1 x.local 1 typ host", "road")
        assertEquals("v=0", offer.getString("sdp"))
        assertEquals("road", offer.getJSONArray("cameras").getString(0))
        assertEquals(0, offer.getJSONArray("bridgeServicesOut").length())
        assertTrue(offer.getBoolean("inCar"))
        assertEquals("v=0\r\n", LiveVideoSignal.answer(JSONObject().put("type", "answer").put("sdp", "v=0\r\n")))
        assertTrue(runCatching { LiveVideoSignal.answer(JSONObject().put("sdp", "v=0")) }.isFailure)
        val switch = JSONObject(LiveVideoSignal.cameraSwitch("driver"))
        assertEquals("livestreamCameraSwitch", switch.getString("type"))
        assertEquals("driver", switch.getJSONObject("data").getString("camera"))
    }
}
