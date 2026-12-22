package ai.asius.app.core

import org.junit.Assert.*
import org.junit.Test

class CarLiveVideoPolicyTest {
    @Test fun watchdogAllowsLongerInitialCellularConnect() {
        assertEquals(12_000L, CarLiveVideoPolicy.watchdogTimeoutMs(receiving = false, switching = false))
        assertEquals(5_000L, CarLiveVideoPolicy.watchdogTimeoutMs(receiving = true, switching = false))
        assertEquals(2_500L, CarLiveVideoPolicy.watchdogTimeoutMs(receiving = true, switching = true))
        assertEquals(2_500L, CarLiveVideoPolicy.watchdogTimeoutMs(receiving = false, switching = true))
    }

    @Test fun transientNetworkErrorsRetryWhileConfigErrorsStop() {
        assertTrue(CarLiveVideoPolicy.isRetryableError("Device cannot reach the video service. Check its internet connection and retry."))
        assertTrue(CarLiveVideoPolicy.isRetryableError("Camera connection failed"))
        assertTrue(CarLiveVideoPolicy.isRetryableError(null))
        assertFalse(CarLiveVideoPolicy.isRetryableError("Enable Asius services on the device to use internet video."))
        assertFalse(CarLiveVideoPolicy.isRetryableError("Device TURN authentication failed. Update the device software."))
        assertFalse(CarLiveVideoPolicy.isRetryableError("Asius API is disabled. Use Bluetooth or select an API server in the app."))
        assertFalse(CarLiveVideoPolicy.isRetryableError("Connect the app to the internet to use Live."))
        assertFalse(CarLiveVideoPolicy.isRetryableError("Video connection limit reached. Try again in one minute."))
    }

    @Test fun retryBackoffIsBounded() {
        assertEquals(3_000L, CarLiveVideoPolicy.retryDelayMs(0))
        assertEquals(5_000L, CarLiveVideoPolicy.retryDelayMs(1))
        assertEquals(8_000L, CarLiveVideoPolicy.retryDelayMs(2))
        assertEquals(12_000L, CarLiveVideoPolicy.retryDelayMs(3))
        assertEquals(12_000L, CarLiveVideoPolicy.retryDelayMs(10))
    }
}
