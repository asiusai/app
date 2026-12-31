package ai.asius.app.car

import ai.asius.app.core.CarDriverState
import ai.asius.app.core.CarDrivingTone
import ai.asius.app.core.CarHudLayout
import ai.asius.app.core.CarTheme
import android.content.Context
import android.graphics.*
import android.os.Build

/** What Home shows over the map: speed with the road speed limit, driver monitoring, the driving border, and a status label. */
data class CarHudState(val speed: Int?, val limit: Int?, val tone: CarDrivingTone, val driver: CarDriverState?, val status: String?, val metric: Boolean = true, val darkMode: Boolean = true)

/** Draws the Home driving display on the car surface, with the app's sizes and colors in dp. */
class CarHud(context: Context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val modelPath = Path()
    private val rect = RectF()
    private val strokeRect = RectF()
    private val person = BitmapFactory.decodeResource(context.resources, ai.asius.app.R.drawable.car_dm_person)
    private val cone = BitmapFactory.decodeResource(context.resources, ai.asius.app.R.drawable.car_dm_cone)
    private val coneGreen = PorterDuffColorFilter(Color.rgb(0, 0xff, 0x40), PorterDuff.Mode.SRC_IN)
    private val coneOrange = PorterDuffColorFilter(Color.rgb(0xff, 0x73, 0), PorterDuff.Mode.SRC_IN)
    private val coneRed = PorterDuffColorFilter(Color.rgb(0xff, 0, 0), PorterDuff.Mode.SRC_IN)
    private var personTintColor: Int? = null
    private var personTintFilter: PorterDuffColorFilter? = null
    private fun weight(value: Int): Typeface = if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, value, false)
        else Typeface.create("sans-serif", if (value >= 600) Typeface.BOLD else Typeface.NORMAL)
    private val bold = weight(800)
    private val semibold = weight(650)

    private companion object {
        val PATH_GRADIENT_COLORS = ai.asius.app.core.CarModelOverlay.PATH_GRADIENT.map { it.second }.toIntArray()
        val PATH_GRADIENT_POSITIONS = ai.asius.app.core.CarModelOverlay.PATH_GRADIENT.map { it.first }.toFloatArray()
    }

    /** [area] is the host's stable map area in surface pixels; the border follows the whole surface. */
    fun draw(canvas: Canvas, state: CarHudState, width: Int, height: Int, area: Rect, density: Float) {
        canvas.save(); canvas.scale(density, density)
        val w = width / density; val h = height / density
        val left = area.left / density; val top = area.top / density; val right = area.right / density; val bottom = area.bottom / density
        val layout = CarHudLayout.compute(w, h, left, top, right, bottom)
        val palette = CarTheme.hudPalette(state.darkMode)
        var y = layout.safeTop
        state.driver?.let { drawDriver(canvas, it, palette, layout.safeRight - layout.driverRadius, y + layout.driverRadius, layout.driverRadius); y += layout.driverRadius * 2 + layout.gap }
        if (state.speed != null) { drawSpeed(canvas, state, palette, layout.safeRight, y + layout.pillHeight, layout.pillHeight, layout.scale); y += layout.pillHeight + layout.gap }
        state.status?.let {
            val center = if (y > layout.safeTop) null else (layout.safeLeft + layout.safeRight) / 2
            drawStatus(canvas, it, palette, center, layout.safeLeft, layout.safeRight, y, layout.pillHeight, layout.scale, layout.maxStatusWidth)
        }
        drawBorder(canvas, state.tone, w, h)
        canvas.restore()
    }

    /**
     * Speed as Google Maps shows it on Android Auto (Car App templates have no speed component): a pill on the host's button surface
     * with the speed and its unit, and the road speed limit sign over the pill's left end. The pill ends at [right] and [bottom].
     */
    private fun drawSpeed(canvas: Canvas, state: CarHudState, palette: CarTheme.HudPalette, right: Float, bottom: Float, height: Float, scale: Float) {
        val speed = state.speed ?: return
        val speedText = speed.toString()
        val unit = if (state.metric) "km/h" else "mph"
        paint.reset(); paint.isAntiAlias = true
        // Paint.reset() keeps the text alignment, so set it every time.
        paint.textAlign = Paint.Align.CENTER
        paint.typeface = bold; paint.textSize = 26f * scale
        val speedWidth = paint.measureText(speedText)
        paint.typeface = semibold; paint.textSize = 12f * scale
        val textWidth = maxOf(speedWidth, paint.measureText(unit))
        val sign = if (state.limit != null) height else 0f
        val left = right - maxOf(height, sign + textWidth + 32f * scale)
        val top = bottom - height
        rect.set(if (state.limit != null) left + height / 2 else left, top, right, bottom)
        button(canvas, rect, height / 2, palette)
        val cx = (left + sign + right) / 2
        paint.reset(); paint.isAntiAlias = true; paint.textAlign = Paint.Align.CENTER
        paint.typeface = bold; paint.textSize = 26f * scale; paint.color = palette.textPrimary
        canvas.drawText(speedText, cx, top + 30f * scale, paint)
        paint.typeface = semibold; paint.textSize = 12f * scale; paint.color = palette.textSecondary
        canvas.drawText(unit, cx, top + 46f * scale, paint)
        paint.textAlign = Paint.Align.LEFT
        state.limit?.let { drawSign(canvas, it, left, bottom, height / 2) }
    }
    /** The red-ringed speed limit sign: white, with a shadow, filling [radius] from (x, bottom). */
    private fun drawSign(canvas: Canvas, value: Int, x: Float, bottom: Float, radius: Float) {
        val cx = x + radius; val cy = bottom - radius
        paint.reset(); paint.isAntiAlias = true
        paint.color = Color.WHITE; paint.style = Paint.Style.FILL
        paint.setShadowLayer(6f, 0f, 2f, Color.argb(0x66, 0, 0, 0))
        canvas.drawCircle(cx, cy, radius, paint)
        paint.clearShadowLayer()
        paint.style = Paint.Style.STROKE; paint.strokeWidth = radius * 0.2f; paint.color = Color.rgb(0xe2, 0x3b, 0x3b)
        canvas.drawCircle(cx, cy, radius * 0.86f, paint)
        paint.style = Paint.Style.FILL; paint.color = Color.rgb(0x11, 0x11, 0x11)
        paint.typeface = bold; paint.textSize = radius * (if (value >= 100) 0.66f else 0.8f); paint.textAlign = Paint.Align.CENTER
        canvas.drawText(value.toString(), cx, cy - (paint.ascent() + paint.descent()) / 2, paint)
        paint.textAlign = Paint.Align.LEFT
    }

    /** openpilot's driver icon in an Android Auto round button: the cone follows the head and turns orange, then red, as attention drops. */
    private fun drawDriver(canvas: Canvas, driver: CarDriverState, palette: CarTheme.HudPalette, cx: Float, cy: Float, radius: Float) {
        rect.set(cx - radius, cy - radius, cx + radius, cy + radius)
        button(canvas, rect, radius, palette)
        paint.reset(); paint.isAntiAlias = true; paint.isFilterBitmap = true
        val inset = radius * (25f / 34f)
        rect.set(cx - inset, cy - inset, cx + inset, cy + inset)
        palette.personTint?.let { tint ->
            if (personTintColor != tint) {
                personTintColor = tint
                personTintFilter = PorterDuffColorFilter(tint, PorterDuff.Mode.SRC_IN)
            }
            paint.colorFilter = personTintFilter
        }
        // Without a face, a dimmed driver, as the app shows no cone.
        if (!driver.face) { paint.alpha = 0x66; canvas.drawBitmap(person, null, rect, paint); paint.colorFilter = null; return }
        canvas.drawBitmap(person, null, rect, paint)
        paint.colorFilter = when (driver.level) { 2 -> coneRed; 1 -> coneOrange; else -> coneGreen }
        canvas.save(); canvas.rotate(driver.rotation.toFloat(), cx, cy)
        canvas.drawBitmap(cone, null, rect, paint)
        canvas.restore()
        paint.colorFilter = null
    }

    /** Android Auto's button surface, adapting between night (#242627 / #42464D) and day (#FFFFFF / #DADCE0). */
    private fun button(canvas: Canvas, bounds: RectF, radius: Float, palette: CarTheme.HudPalette) {
        paint.reset(); paint.isAntiAlias = true
        paint.style = Paint.Style.FILL; paint.color = palette.surface
        if (palette.shadow) paint.setShadowLayer(6f, 0f, 2f, Color.argb(0x33, 0, 0, 0))
        canvas.drawRoundRect(bounds, radius, radius, paint)
        paint.clearShadowLayer()
        paint.style = Paint.Style.STROKE; paint.strokeWidth = 2f; paint.color = palette.outline
        strokeRect.set(bounds.left + 1f, bounds.top + 1f, bounds.right - 1f, bounds.bottom - 1f)
        canvas.drawRoundRect(strokeRect, radius - 1f, radius - 1f, paint)
        paint.style = Paint.Style.FILL
    }

    /** A label on Android Auto's button surface, fully rounded. */
    private fun pill(canvas: Canvas, left: Float, top: Float, width: Float, height: Float, palette: CarTheme.HudPalette) {
        val typeface = paint.typeface; val size = paint.textSize; val align = paint.textAlign
        rect.set(left, top, left + width, top + height)
        button(canvas, rect, height / 2, palette)
        paint.typeface = typeface; paint.textSize = size; paint.textAlign = align
    }

    private fun fitLabel(label: String, maxTextWidth: Float): String {
        if (paint.measureText(label) <= maxTextWidth) return label
        val ellipsis = "…"
        val budget = (maxTextWidth - paint.measureText(ellipsis)).coerceAtLeast(0f)
        val count = paint.breakText(label, true, budget, null)
        return if (count <= 0) ellipsis else label.substring(0, count).trimEnd() + ellipsis
    }

    /** A status label, centered at [centerX], or right-aligned at [right] when [centerX] is null. */
    private fun drawStatus(canvas: Canvas, label: String, palette: CarTheme.HudPalette, centerX: Float?, leftBound: Float, right: Float, top: Float, height: Float, scale: Float, maxWidth: Float) {
        paint.reset(); paint.isAntiAlias = true
        paint.typeface = semibold; paint.textSize = 22f * scale; paint.textAlign = Paint.Align.CENTER
        val horizontalPadding = 48f * scale
        val shown = fitLabel(label, (maxWidth - horizontalPadding).coerceAtLeast(24f))
        val width = minOf(maxWidth, paint.measureText(shown) + horizontalPadding)
        val pillLeft = ((centerX ?: (right - width / 2)) - width / 2).coerceIn(leftBound, maxOf(leftBound, right - width))
        pill(canvas, pillLeft, top, width, height, palette)
        paint.color = palette.textPrimary
        canvas.drawText(shown, pillLeft + width / 2, top + height / 2 - (paint.ascent() + paint.descent()) / 2, paint)
        paint.textAlign = Paint.Align.LEFT
    }

    /** openpilot's lane lines, road edges, and path, in video pixels, cropped like the video to fill the surface. */
    fun drawModel(canvas: Canvas, overlay: ai.asius.app.core.CarModelOverlay.Overlay, frameWidth: Int, frameHeight: Int, width: Int, height: Int) {
        val scale = maxOf(width.toFloat() / frameWidth, height.toFloat() / frameHeight)
        canvas.save()
        canvas.translate((width - frameWidth * scale) / 2, (height - frameHeight * scale) / 2)
        canvas.scale(scale, scale)
        paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.FILL
        fun fillPolygon(points: List<Pair<Double, Double>>) {
            modelPath.rewind()
            val first = points[0]
            modelPath.moveTo(first.first.toFloat(), first.second.toFloat())
            for (i in 1 until points.size) {
                val p = points[i]
                modelPath.lineTo(p.first.toFloat(), p.second.toFloat())
            }
            modelPath.close()
            canvas.drawPath(modelPath, paint)
        }
        for (line in overlay.lines) if (line.points.size >= 3) { paint.color = line.color; fillPolygon(line.points) }
        val path = overlay.path
        if (path.size >= 3) {
            var top = Double.POSITIVE_INFINITY; var bottom = Double.NEGATIVE_INFINITY
            for (i in 0 until path.size) {
                val y = path[i].second
                if (y < top) top = y
                if (y > bottom) bottom = y
            }
            if (bottom > top) {
                paint.shader = LinearGradient(0f, bottom.toFloat(), 0f, top.toFloat(), PATH_GRADIENT_COLORS, PATH_GRADIENT_POSITIONS, Shader.TileMode.CLAMP)
                fillPolygon(path)
                paint.shader = null
            }
        }
        canvas.restore()
    }

    private fun drawBorder(canvas: Canvas, tone: CarDrivingTone, w: Float, h: Float) {
        val color = when (tone) {
            CarDrivingTone.ENGAGED -> Color.rgb(0x17, 0xc5, 0x5b)
            CarDrivingTone.WARNING -> Color.rgb(0xff, 0x8a, 0x00)
            CarDrivingTone.ERROR -> Color.rgb(0xe5, 0x48, 0x4d)
            CarDrivingTone.NONE -> return
        }
        paint.reset(); paint.isAntiAlias = true
        paint.style = Paint.Style.STROKE; paint.strokeWidth = 4f; paint.color = color
        rect.set(2f, 2f, w - 2f, h - 2f)
        canvas.drawRoundRect(rect, 16f, 16f, paint)
    }
}
