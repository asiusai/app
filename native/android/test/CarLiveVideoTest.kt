package ai.asius.app.core

import ai.asius.app.car.CarLiveVideoDisposals
import ai.asius.app.car.CarLiveVideoLifecycle
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class CarLiveVideoTest {
    private fun drain(queue: ArrayDeque<Runnable>) {
        while (queue.isNotEmpty()) queue.removeFirst().run()
    }

    @Test fun startErrorsDisplayAfterDisconnectAndNeverGetOverwrittenByStaleReports() {
        val posted = ArrayDeque<Runnable>()
        var closed = false
        val statuses = mutableListOf<String?>()
        val lifecycle = CarLiveVideoLifecycle({ posted.addLast(it) }, { closed }) { statuses.add(it) }
        var disconnects = 0
        var retries = 0

        // Simulate restart(): disconnect -> generation 1, queue "Connecting camera" for gen 1.
        val attemptGen = lifecycle.nextGeneration()
        lifecycle.report("Connecting camera", attemptGen)

        // Attempt 1 fails synchronously with a non-retryable error before the main queue drains.
        val nonRetryable = "Enable Asius services on the device to use internet video."
        assertTrue(lifecycle.failStart(attemptGen, nonRetryable, { disconnects++; lifecycle.nextGeneration() }, { retries++ }))
        assertEquals(1, disconnects)
        assertEquals(0, retries)

        // A stale report from attemptGen (e.g. a late callback) must also be dropped.
        lifecycle.report("Waiting for camera video", attemptGen)
        drain(posted)
        assertEquals(listOf<String?>(nonRetryable), statuses)

        // A stale failure from attemptGen must be ignored after generation moved on.
        assertFalse(lifecycle.failStart(attemptGen, "Old error", { disconnects++; lifecycle.nextGeneration() }, { retries++ }))
        drain(posted)
        assertEquals(1, disconnects)
        assertEquals(0, retries)
        assertEquals(listOf<String?>(nonRetryable), statuses)

        // Retryable errors display visibly and schedule a retry.
        val retryGen = lifecycle.generation
        val retryable = "Device cannot reach the video service. Check its internet connection and retry."
        assertTrue(lifecycle.failStart(retryGen, retryable, { disconnects++; lifecycle.nextGeneration() }, { retries++ }))
        drain(posted)
        assertEquals(2, disconnects)
        assertEquals(1, retries)
        assertEquals(retryable, statuses.last())

        // Closing drops pending status reports.
        val closeGen = lifecycle.generation
        lifecycle.report("Late message", closeGen)
        closed = true
        drain(posted)
        assertEquals(retryable, statuses.last())
    }

    @Test fun eglReleaseWaitsForAllEarlierInFlightDisposals() {
        val disposals = CarLiveVideoDisposals()
        val firstDisposalDone = AtomicBoolean(false)
        val secondDisposalDone = AtomicBoolean(false)
        val eglReleased = CountDownLatch(1)
        val releasedEarly = AtomicBoolean(false)
        val releaseCalls = AtomicInteger(0)

        // Simulate two earlier disconnect(releaseEgl = false) background disposals still in flight
        // when close() calls disconnect(releaseEgl = true) with resources == null.
        val firstLatch = disposals.track()
        val secondLatch = disposals.track()
        val allowFirst = CountDownLatch(1)
        val allowSecond = CountDownLatch(1)

        Thread {
            allowFirst.await(5, TimeUnit.SECONDS)
            firstDisposalDone.set(true)
            disposals.finish(firstLatch)
        }.start()
        Thread {
            allowSecond.await(5, TimeUnit.SECONDS)
            secondDisposalDone.set(true)
            disposals.finish(secondLatch)
        }.start()

        disposals.awaitAndRelease {
            if (!firstDisposalDone.get() || !secondDisposalDone.get()) releasedEarly.set(true)
            releaseCalls.incrementAndGet()
            eglReleased.countDown()
        }

        // EGL must stay alive while either prior disposal is still running.
        assertFalse(eglReleased.await(80, TimeUnit.MILLISECONDS))
        allowFirst.countDown()
        assertFalse(eglReleased.await(80, TimeUnit.MILLISECONDS))
        allowSecond.countDown()

        assertTrue(eglReleased.await(5, TimeUnit.SECONDS))
        assertFalse(releasedEarly.get())
        assertEquals(1, releaseCalls.get())

        // With no pending disposals left, a subsequent release completes promptly.
        val idleReleased = CountDownLatch(1)
        disposals.awaitAndRelease { idleReleased.countDown() }
        assertTrue(idleReleased.await(5, TimeUnit.SECONDS))
    }
}
