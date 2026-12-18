package ai.asius.app.core

import org.json.JSONObject
import java.util.Locale
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.roundToInt

/** Driver monitoring as Home shows it. Level 0 is attentive, 1 distracted, 2 critical. Rotation turns the cone, in degrees. */
data class CarDriverState(val face: Boolean, val level: Int, val rotation: Double)

/** The driving border on Home: green while engaged, orange for prompts, red for critical alerts. */
enum class CarDrivingTone { NONE, ENGAGED, WARNING, ERROR }

/** Only current telemetry can enable car controls or describe the device state. */
data class CarDeviceState(
    val connected: Boolean, val connection: String, val ignition: String,
    val software: String, val health: String,
    val notices: List<CarDeviceNotice>,
    val metric: Boolean?, val speed: Int?,
    /** openpilot's LongitudinalPersonality: 0 aggressive, 1 standard, 2 relaxed. Null when unknown. */
    val personality: Int? = null,
    val engaged: Boolean = false, val driver: CarDriverState? = null,
) {
    val tone: CarDrivingTone get() {
        val alert = notices.firstOrNull { it.id == "driving" }
        return when {
            alert?.error == true -> CarDrivingTone.ERROR
            alert?.urgent == true -> CarDrivingTone.WARNING
            engaged -> CarDrivingTone.ENGAGED
            else -> CarDrivingTone.NONE
        }
    }
    companion object {
        /** Same head direction as the app's driver monitoring icon. */
        fun headRotation(pitch: Double, yaw: Double, rightHandDrive: Boolean) =
            Math.toDegrees(atan2((pitch + PI / 30) * 2, yaw * if (rightHandDrive) 1 else -1)) - 90
        fun from(event: JSONObject?, connection: JSONObject): CarDeviceState {
            val bluetooth = connection.optBoolean("bluetooth")
            val internet = connection.optBoolean("internet")
            val connected = bluetooth || internet
            val link = when { bluetooth && internet -> "Bluetooth + Internet"; bluetooth -> "Bluetooth"; internet -> "Internet"; else -> "Disconnected" }
            val payload = event?.optJSONObject("payload")?.takeIf { connected && CarNavigationState.from(event).fresh }
            val services = payload?.optJSONObject("services")
            val device = services?.optJSONObject("deviceState")
            val peripheral = services?.optJSONObject("peripheralState")
            fun flag(name: String) = when (payload?.optJSONObject("params")?.opt(name)) {
                true, 1, "1" -> true
                false, 0, "0" -> false
                else -> null
            }
            val metric = flag("IsMetric")
            val personality = payload?.optJSONObject("params")?.opt("LongitudinalPersonality")?.toString()?.toIntOrNull()?.takeIf { it in 0..2 }
            val car = services?.optJSONObject("carState")?.takeIf { device?.optBoolean("started") == true && it.optBoolean("canValid") }
            val velocity = car?.optDouble("vEgoCluster")?.takeIf { it.isFinite() && it > 0 } ?: car?.optDouble("vEgo")
            val speed = if (device?.opt("started") == false) 0 else velocity?.takeIf { it.isFinite() }
                ?.let { (it.coerceAtLeast(0.0) * if (metric != false) 3.6 else 2.236936).roundToInt() }
            val started = device?.optBoolean("started") == true
            val engaged = started && services?.optJSONObject("selfdriveState")?.optBoolean("enabled") == true
            val driver = services?.optJSONObject("driverMonitoringState")?.takeIf { started }?.let { monitoring ->
                val vision = monitoring.optJSONObject("visionPolicyState")?.takeIf { monitoring.optString("activePolicy") == "vision" }
                val pose = vision?.optJSONObject("pose")
                fun angle(name: String) = pose?.optDouble(name)?.takeIf { it.isFinite() } ?: 0.0
                val level = when (monitoring.optString("alertLevel")) { "three" -> 2; "one", "two" -> 1; else -> 0 }
                CarDriverState(vision?.optBoolean("faceDetected") == true, level, headRotation(angle("pitch"), angle("yaw"), monitoring.optBoolean("isRHD")))
            }
            val version = payload?.optJSONObject("version")
            val software = listOfNotNull(version?.optString("version"), version?.optString("branch")).filter { it.isNotBlank() }.joinToString(" · ").ifEmpty { "Unavailable" }
            val stats = mutableListOf<String>()
            fun stat(value: Double?, suffix: String) { if (value != null && value.isFinite() && value > 0) stats.add(String.format(Locale.US, "%.1f%s", value, suffix)) }
            stat(peripheral?.optDouble("voltage")?.div(1000), " V")
            val power = listOfNotNull(device?.optDouble("somPowerDrawW"), device?.optDouble("powerDrawW"), peripheral?.let { it.optDouble("voltage") * it.optDouble("current") / 1000000 })
                .firstOrNull { it.isFinite() && it > 0 }
            stat(power, " W")
            val temperatures = listOf("cpuTempC", "gpuTempC").flatMap { field ->
                val values = device?.optJSONArray(field)
                if (values == null) emptyList() else (0 until values.length()).map { values.optDouble(it) }
            } + listOfNotNull(device?.optDouble("memoryTempC"))
            stat(temperatures.filter { it.isFinite() && it > 0 }.maxOrNull(), "°C")
            val ignition = when { device == null || !device.has("started") -> "Waiting for device status"; device.optBoolean("started") -> "Ignition on"; else -> "Ignition off" }
            return CarDeviceState(connected, link, ignition, software, stats.joinToString(" · ").ifEmpty { "Unavailable" }, CarDeviceNotice.from(payload), metric, speed, personality, engaged, driver)
        }
    }
}
