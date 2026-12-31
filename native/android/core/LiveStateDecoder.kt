package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject

/** Only authenticated messages reach this decoder. Transport baselines stay separate. */
class LiveStateDecoder {
    private data class Base(val stream: String, val sequence: Long, val state: JSONObject)
    private data class Latest(val boot: String, val time: Double, val retired: MutableSet<String>)
    private val bases = mutableMapOf<String, Base>()
    private val latest = mutableMapOf<String, Latest>()
    private fun copyValue(value: Any?): Any? = when (value) {
        is JSONObject -> copyObject(value)
        is JSONArray -> copyArray(value)
        else -> value
    }
    private fun copyArray(source: JSONArray): JSONArray {
        val result = JSONArray()
        for (i in 0 until source.length()) result.put(copyValue(source.get(i)))
        return result
    }
    private fun copyObject(source: JSONObject): JSONObject {
        val result = JSONObject()
        for (key in source.keys()) result.put(key, copyValue(source.get(key)))
        return result
    }
    private fun merge(old: JSONObject, patch: JSONObject): JSONObject {
        val result = copyObject(old)
        for (key in patch.keys()) {
            val value = patch.get(key)
            if (value == JSONObject.NULL) result.remove(key)
            else result.put(key, if (value is JSONObject) merge(old.optJSONObject(key) ?: JSONObject(), value) else copyValue(value))
        }
        return result
    }
    fun receive(peer: String, kind: String, value: JSONObject?): JSONObject? {
        value ?: return null
        val stream = value.optString("stream"); val sequence = value.optLong("sequence", -1)
        val changes = value.optJSONObject("changes") ?: return null
        if (stream.isEmpty() || sequence < 1) return null
        val key = "$peer:$kind"; val old = bases[key]
        if (old?.stream == stream && sequence <= old.sequence) return null
        val full = value.optBoolean("full")
        if (!full && (old == null || old.stream != stream || old.sequence != value.optLong("base", -1))) return null
        val state = merge(if (full) JSONObject() else old!!.state, changes)
        val boot = state.optString("bootId"); val time = state.optDouble("sampledAt")
        if (boot.isEmpty() || !time.isFinite()) return null
        bases[key] = Base(stream, sequence, state)
        val previous = latest[peer]
        if (previous != null && (boot in previous.retired || (boot == previous.boot && time <= previous.time))) return null
        val retired = previous?.retired ?: mutableSetOf()
        if (previous != null && previous.boot != boot) retired.add(previous.boot)
        latest[peer] = Latest(boot, time, retired)
        return copyObject(state)
    }
}
