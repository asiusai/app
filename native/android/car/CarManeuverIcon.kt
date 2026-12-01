package ai.asius.app.car

import android.graphics.*
import androidx.car.app.model.CarIcon
import androidx.core.graphics.drawable.IconCompat

/** Supply maneuver artwork as well as semantic types for hosts that require both. */
object CarManeuverIcon {
    private val cache = mutableMapOf<String, CarIcon>()
    fun get(type: String, modifier: String): CarIcon = cache.getOrPut("$type:$modifier") {
        val bitmap = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE; style = Paint.Style.STROKE; strokeWidth = 12f
            strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND
        }
        if (modifier.contains("left")) canvas.scale(-1f, 1f, 64f, 64f)
        val path = Path()
        when {
            type == "arrive" -> {
                path.moveTo(36f, 110f); path.lineTo(36f, 20f); path.lineTo(100f, 20f)
                path.lineTo(88f, 43f); path.lineTo(100f, 66f); path.lineTo(36f, 66f)
            }
            type.contains("roundabout") || type.contains("rotary") -> {
                path.moveTo(64f, 112f); path.lineTo(64f, 86f)
                path.arcTo(RectF(34f, 26f, 94f, 86f), 90f, 285f, false)
                path.moveTo(94f, 62f); path.lineTo(106f, 43f); path.moveTo(94f, 62f); path.lineTo(78f, 44f)
            }
            modifier == "uturn" -> {
                path.moveTo(36f, 110f); path.lineTo(36f, 46f); path.cubicTo(36f, 12f, 92f, 12f, 92f, 46f)
                path.lineTo(92f, 86f); path.moveTo(72f, 66f); path.lineTo(92f, 86f); path.lineTo(112f, 66f)
            }
            modifier.startsWith("slight") || type == "fork" -> {
                path.moveTo(36f, 110f); path.lineTo(36f, 80f); path.lineTo(96f, 20f)
                path.moveTo(66f, 20f); path.lineTo(96f, 20f); path.lineTo(96f, 50f)
            }
            modifier.startsWith("sharp") -> {
                path.moveTo(36f, 110f); path.lineTo(36f, 32f); path.lineTo(100f, 84f)
                path.moveTo(100f, 54f); path.lineTo(100f, 84f); path.lineTo(70f, 84f)
            }
            modifier.contains("left") || modifier.contains("right") -> {
                path.moveTo(36f, 110f); path.lineTo(36f, 62f); path.quadTo(36f, 38f, 60f, 38f); path.lineTo(108f, 38f)
                path.moveTo(87f, 17f); path.lineTo(108f, 38f); path.lineTo(87f, 59f)
            }
            else -> {
                path.moveTo(64f, 110f); path.lineTo(64f, 18f)
                path.moveTo(40f, 42f); path.lineTo(64f, 18f); path.lineTo(88f, 42f)
            }
        }
        canvas.drawPath(path, paint)
        CarIcon.Builder(IconCompat.createWithBitmap(bitmap)).build()
    }
}
