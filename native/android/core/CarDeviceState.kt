package ai.asius.app.core

import org.json.JSONObject
import java.util.Locale
import kotlin.math.roundToInt

/** Only current telemetry can enable car controls or describe the device state. */
data class CarDeviceState(
    val connected: Boolean, val connection: String, val ignition: String,
    val software: String, val health: String,
    val gpu: Boolean?, val notices: List<CarDeviceNotice>,
    val metric: Boolean?, val speed: Int?, val cruise: Int?,
) {
    val gpuLabel get() = when (gpu) { true -> "big GPU connected"; false -> "big GPU disconnected"; null -> "big GPU unavailable" }
    companion object {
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
            val car = services?.optJSONObject("carState")?.takeIf { device?.optBoolean("started") == true && it.optBoolean("canValid") }
            val velocity = car?.optDouble("vEgoCluster")?.takeIf { it.isFinite() && it > 0 } ?: car?.optDouble("vEgo")
            val speed = if (device?.opt("started") == false) 0 else velocity?.takeIf { it.isFinite() }
                ?.let { (it.coerceAtLeast(0.0) * if (metric != false) 3.6 else 2.236936).roundToInt() }
            val engaged = services?.optJSONObject("selfdriveState")?.optBoolean("enabled") == true
            val cruise = car?.optDouble("vCruiseCluster")?.takeIf { engaged && it.isFinite() && it > 0 && it < 255 }
                ?.let { (it * if (metric != false) 1.0 else 0.621371).roundToInt() }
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
            val gpu = device?.opt("chestnutPresent") as? Boolean
            return CarDeviceState(connected, link, ignition, software, stats.joinToString(" · ").ifEmpty { "Unavailable" }, gpu, CarDeviceNotice.from(payload), metric, speed, cruise)
        }
    }
}
