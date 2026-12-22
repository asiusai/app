package ai.asius.app.core

/** Reconnect timing and transient-error classification for Android Auto live video. */
object CarLiveVideoPolicy {
    const val PREPARE_LIVE_TIMEOUT_MS = 20_000L
    const val INITIAL_FRAME_TIMEOUT_MS = 12_000L
    const val STALL_TIMEOUT_MS = 5_000L
    const val SWITCH_TIMEOUT_MS = 2_500L

    private val NON_RETRYABLE = listOf(
        "Connect the app to the internet",
        "Enable Asius services",
        "authentication failed",
        "Asius API is disabled",
        "Video credentials expired",
        "Video connection limit reached",
        "Invalid video setup response",
    )

    fun watchdogTimeoutMs(receiving: Boolean, switching: Boolean): Long = when {
        switching -> SWITCH_TIMEOUT_MS
        receiving -> STALL_TIMEOUT_MS
        else -> INITIAL_FRAME_TIMEOUT_MS
    }

    fun isRetryableError(message: String?): Boolean {
        if (message.isNullOrBlank()) return true
        return NON_RETRYABLE.none { message.contains(it, ignoreCase = true) }
    }

    fun retryDelayMs(attempt: Int): Long = when {
        attempt <= 0 -> 3_000L
        attempt == 1 -> 5_000L
        attempt == 2 -> 8_000L
        else -> 12_000L
    }
}
