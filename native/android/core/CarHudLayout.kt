package ai.asius.app.core

/**
 * Safe placement and compact scaling for the Android Auto driving display.
 * Keeps the 720p widescreen layout unchanged while preventing overlap with
 * top-right or right-edge host action strips on smaller head units.
 */
data class CarHudLayout(
    val scale: Float,
    val safeLeft: Float,
    val safeTop: Float,
    val safeRight: Float,
    val driverRadius: Float,
    val pillHeight: Float,
    val gap: Float,
    val maxStatusWidth: Float,
) {
    companion object {
        const val EDGE = 16f
        private const val BASE_WIDTH = 1190f
        private const val BASE_HEIGHT = 700f

        fun compute(width: Float, height: Float, areaLeft: Float, areaTop: Float, areaRight: Float, areaBottom: Float): CarHudLayout {
            val scale = minOf(width / BASE_WIDTH, height / BASE_HEIGHT).coerceIn(0.72f, 1.0f)
            val driverRadius = 34f * scale
            val pillHeight = 56f * scale
            val gap = 12f * scale
            val minRightEdge = maxOf(EDGE, width - EDGE)
            val safeLeft = maxOf(EDGE, areaLeft).coerceAtMost(minRightEdge)
            val rawRight = if (areaRight > 0f) minOf(minRightEdge, areaRight) else minRightEdge
            val safeRight = rawRight.coerceIn(minOf(minRightEdge, safeLeft + 80f * scale), minRightEdge)
            val rawTop = maxOf(EDGE, areaTop)
            val maxTop = maxOf(EDGE, (if (areaBottom > 0f) minOf(height - EDGE, areaBottom) else height - EDGE) - pillHeight)
            val safeTop = rawTop.coerceAtMost(maxTop)
            val maxStatusWidth = maxOf(120f * scale, safeRight - safeLeft)
            return CarHudLayout(scale, safeLeft, safeTop, safeRight, driverRadius, pillHeight, gap, maxStatusWidth)
        }
    }
}
