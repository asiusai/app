package ai.asius.app.core

/** Activity instances can overlap during replacement or task relaunch. Main thread only. */
class SessionActivities {
    private val started = mutableSetOf<Any>()
    fun start(owner: Any) { started.add(owner) }
    fun stop(owner: Any, changingConfiguration: Boolean): Boolean {
        started.remove(owner)
        return started.isEmpty() && !changingConfiguration
    }
    fun destroy(owner: Any, finishing: Boolean): Boolean {
        started.remove(owner)
        return started.isEmpty() && finishing
    }
}
