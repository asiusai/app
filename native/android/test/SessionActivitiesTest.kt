package ai.asius.app.core

import org.junit.Assert.*
import org.junit.Test

class SessionActivitiesTest {
    @Test fun finishingOldActivityDoesNotCloseReplacement() {
        val owners = SessionActivities()
        val old = Any(); val replacement = Any()
        owners.start(old)
        owners.start(replacement)
        assertFalse(owners.stop(old, false))
        assertFalse(owners.destroy(old, true))
        assertTrue(owners.stop(replacement, false))
        assertTrue(owners.destroy(replacement, true))
    }

    @Test fun rotationKeepsSessionUntilReplacementStarts() {
        val owners = SessionActivities()
        val old = Any(); val replacement = Any()
        owners.start(old)
        assertFalse(owners.stop(old, true))
        assertFalse(owners.destroy(old, false))
        owners.start(replacement)
        assertTrue(owners.stop(replacement, false))
    }

    @Test fun repeatedStartDoesNotPreventBackgroundCleanup() {
        val owners = SessionActivities()
        val activity = Any()
        owners.start(activity)
        owners.start(activity)
        assertTrue(owners.stop(activity, false))
    }
}
