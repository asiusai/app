package ai.asius.app.core

/** Let the initial return-to-follow animation finish before tracking new fixes. */
class CarCameraUpdates {
    private var key = ""
    private var transitionUntil = 0L

    fun invalidate() { key = "" }
    fun reset() { key = ""; transitionUntil = 0L }

    fun next(nextKey: String, now: Long, initialized: Boolean): Long? {
        if (nextKey == key || now < transitionUntil) return null
        val first = key.isEmpty()
        key = nextKey
        val duration = if (!initialized) 0L else if (first) 1000L else 850L
        if (first) transitionUntil = now + duration
        return duration
    }
}
