package ai.asius.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class CarThemeTest {
    @Test fun mapStyleSwitchesBetweenDayAndNight() {
        assertEquals(CarTheme.MAP_STYLE_LIGHT, CarTheme.mapStyle(darkMode = false))
        assertEquals(CarTheme.MAP_STYLE_DARK, CarTheme.mapStyle(darkMode = true))
        assertNotEquals(CarTheme.mapStyle(darkMode = false), CarTheme.mapStyle(darkMode = true))
    }

    @Test fun hudPaletteAdaptsToDayAndNight() {
        val day = CarTheme.hudPalette(darkMode = false)
        val night = CarTheme.hudPalette(darkMode = true)
        assertNotEquals(day.surface, night.surface)
        assertNotEquals(day.textPrimary, night.textPrimary)
        assertNotNull(day.personTint)
        assertNull(night.personTint)
    }
}
