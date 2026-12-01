package ai.asius.app.car

import android.Manifest
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import androidx.car.app.CarContext
import androidx.car.app.notification.CarAppExtender
import androidx.car.app.notification.CarNotificationManager
import androidx.car.app.notification.CarPendingIntent
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.roundToInt

/** One ongoing notification, owned by the main car session, including simulated guidance. */
class CarNavigationNotifications(private val context: CarContext) {
    private val manager = CarNotificationManager.from(context)
    private val channel = "car_navigation"
    private val id = 702
    private var previous = ""
    private var postedAt = 0L
    val permissionGranted get() = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    init {
        manager.createNotificationChannel(NotificationChannelCompat.Builder(channel, NotificationManagerCompat.IMPORTANCE_HIGH)
            .setName("Navigation guidance").build())
    }
    fun update(instruction: JSONObject?, destination: String, metric: Boolean, demo: Boolean) {
        if (instruction == null || !permissionGranted) { clear(); return }
        val title = instruction.optString("maneuverPrimaryText", "Continue")
        val meters = instruction.getDouble("maneuverDistance")
        val distance = if (metric) "${meters.roundToInt()} m" else "${(meters * 3.28084).roundToInt()} ft"
        val text = "$distance - ${if (demo) "Demo: " else ""}$destination"
        val key = "$title:$text"
        val now = SystemClock.elapsedRealtime()
        if (key == previous && now - postedAt < 3000) return
        val open = CarPendingIntent.getCarApp(context, id, Intent(Intent.ACTION_VIEW)
            .setClass(context, AsiusCarAppService::class.java), PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(ai.asius.app.R.drawable.ic_stat_asius).setContentTitle(title).setContentText(text)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setTimeoutAfter(6000)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .extend(CarAppExtender.Builder().setContentTitle(title).setContentText(text)
                .setContentIntent(open).setImportance(NotificationManagerCompat.IMPORTANCE_HIGH).build())
        try {
            manager.notify(id, notification)
            previous = key; postedAt = now
        } catch (_: SecurityException) {
            // Permission can be revoked between the check and the platform call.
            clear()
        }
    }
    fun clear() { manager.cancel(id); previous = "" }
}
