package ai.asius.app.core

/** Day and night visual palette for Android Auto maps and HUD overlays, matching the host's dark mode. */
object CarTheme {
    const val MAP_STYLE_LIGHT = "mapbox://styles/mapbox/streets-v12"
    const val MAP_STYLE_DARK = "mapbox://styles/mapbox/dark-v11"

    data class HudPalette(
        val surface: Int,
        val outline: Int,
        val textPrimary: Int,
        val textSecondary: Int,
        val personTint: Int?,
        val shadow: Boolean,
    )

    val HUD_DARK = HudPalette(
        surface = 0xff242627.toInt(),
        outline = 0xff42464d.toInt(),
        textPrimary = 0xffffffff.toInt(),
        textSecondary = 0xffbdc1c6.toInt(),
        personTint = null,
        shadow = false,
    )

    val HUD_LIGHT = HudPalette(
        surface = 0xffffffff.toInt(),
        outline = 0xffdadce0.toInt(),
        textPrimary = 0xff202124.toInt(),
        textSecondary = 0xff5f6368.toInt(),
        personTint = 0xff202124.toInt(),
        shadow = true,
    )

    fun mapStyle(darkMode: Boolean): String = if (darkMode) MAP_STYLE_DARK else MAP_STYLE_LIGHT
    fun hudPalette(darkMode: Boolean): HudPalette = if (darkMode) HUD_DARK else HUD_LIGHT
}
