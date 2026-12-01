package ai.asius.app.core

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.*

class CarMapViewportTest {
    @Test fun smallPinchDeltasAccumulateAndKeepTheFingerAnchor() {
        val camera = CarMapViewport().apply { center = NavPoint(59.437, 24.7536) }
        val original = camera.world(camera.center!!)
        repeat(21) { camera.scale(100.0, -50.0, 1.01) }
        val ratio = 1.01.pow(21)
        val result = camera.world(camera.center!!)
        assertEquals(14.0 + log2(ratio), camera.zoom, 1e-9)
        assertEquals((original.first + 100) * ratio - 100, result.first, 1e-6)
        assertEquals((original.second - 50) * ratio + 50, result.second, 1e-6)
        camera.scale(0.0, 0.0, Double.NaN)
        assertTrue(camera.zoom.isFinite())
    }
    @Test fun dragUsesTheCurrentMapRotation() {
        val camera = CarMapViewport().apply { center = NavPoint(0.0, 0.0); bearing = -90.0 }
        val before = camera.world(camera.center!!)
        camera.pan(100.0, 0.0)
        val after = camera.world(camera.center!!)
        assertEquals(before.first, after.first, 1e-6)
        assertEquals(before.second + 100, after.second, 1e-6)
    }
}
