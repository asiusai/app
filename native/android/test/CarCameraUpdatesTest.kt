package ai.asius.app.core

import org.junit.Assert.*
import org.junit.Test

class CarCameraUpdatesTest {
    @Test fun frequentFixesCannotInterruptTheFullReturnToFollow() {
        val updates = CarCameraUpdates()
        assertEquals(1000L, updates.next("first fix", 5000, true))
        for (time in 5100L..5900L step 100) {
            assertNull(updates.next("fix at $time", time, true))
        }
        assertEquals(850L, updates.next("latest fix", 6000, true))
        assertNull(updates.next("latest fix", 6100, true))
    }

    @Test fun userGestureCanStartAnotherFullReturn() {
        val updates = CarCameraUpdates()
        assertEquals(0L, updates.next("initial", 0, false))
        updates.reset()
        assertEquals(1000L, updates.next("follow", 5000, true))
        updates.reset()
        assertEquals(1000L, updates.next("follow after another gesture", 5500, true))
    }
}
