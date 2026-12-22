package ai.asius.app.core

import org.junit.Assert.*
import org.junit.Test

class CarHudLayoutTest {
    @Test fun widescreenDhuKeepsOriginalScaleAndCorners() {
        val layout = CarHudLayout.compute(1190f, 700f, 662f, 16f, 1174f, 684f)
        assertEquals(1.0f, layout.scale, 1e-4f)
        assertEquals(662f, layout.safeLeft, 1e-4f)
        assertEquals(16f, layout.safeTop, 1e-4f)
        assertEquals(1174f, layout.safeRight, 1e-4f)
        assertEquals(34f, layout.driverRadius, 1e-4f)
        assertEquals(56f, layout.pillHeight, 1e-4f)
        assertEquals(12f, layout.gap, 1e-4f)
        assertEquals(512f, layout.maxStatusWidth, 1e-4f)
    }

    @Test fun smallHeadUnitClearsTopRightActionStripAndScalesCompactly() {
        val layout = CarHudLayout.compute(710f, 460f, 16f, 88f, 694f, 444f)
        assertEquals(0.72f, layout.scale, 1e-4f)
        assertEquals(88f, layout.safeTop, 1e-4f)
        assertEquals(694f, layout.safeRight, 1e-4f)
        assertEquals(34f * 0.72f, layout.driverRadius, 1e-4f)
        assertEquals(56f * 0.72f, layout.pillHeight, 1e-4f)
        assertEquals(678f, layout.maxStatusWidth, 1e-4f)
    }

    @Test fun rightEdgeStripShiftsHudLeftOfButtons() {
        val layout = CarHudLayout.compute(800f, 480f, 16f, 80f, 712f, 464f)
        assertEquals(80f, layout.safeTop, 1e-4f)
        assertEquals(712f, layout.safeRight, 1e-4f)
        assertEquals(696f, layout.maxStatusWidth, 1e-4f)
    }

    @Test fun emptyOrTinyAreaStillClampsInsideSurface() {
        val layout = CarHudLayout.compute(800f, 480f, 0f, 0f, 0f, 0f)
        assertEquals(16f, layout.safeLeft, 1e-4f)
        assertEquals(16f, layout.safeTop, 1e-4f)
        assertEquals(784f, layout.safeRight, 1e-4f)
    }
}
