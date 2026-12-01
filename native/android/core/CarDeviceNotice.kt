package ai.asius.app.core

import org.json.JSONArray
import org.json.JSONObject

data class CarDeviceNotice(val id: String, val title: String, val detail: String, val error: Boolean = false, val urgent: Boolean = false) {
    companion object {
        private fun rows(array: JSONArray?) = if (array == null) emptyList() else (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        private fun title(value: String) = value.removePrefix("Offroad_").replace('_', ' ').replace(Regex("([a-z])([A-Z])"), "$1 $2").replaceFirstChar { it.uppercase() }
        fun from(payload: JSONObject?): List<CarDeviceNotice> {
            val services = payload?.optJSONObject("services") ?: return emptyList()
            val started = services.optJSONObject("deviceState")?.optBoolean("started") == true
            val notices = mutableListOf<CarDeviceNotice>()
            val driving = services.optJSONObject("selfdriveState")
            val alertText = listOfNotNull(driving?.optString("alertText1"), driving?.optString("alertText2")).filter { it.isNotBlank() }
            if (started && alertText.isNotEmpty() && driving?.optString("alertSize") != "none") {
                val critical = driving?.optString("alertStatus") == "critical"
                notices.add(CarDeviceNotice("driving", alertText.first(), alertText.drop(1).joinToString(" · "), critical, critical || driving?.optString("alertStatus") == "userPrompt"))
            }
            val failed = rows(services.optJSONObject("managerState")?.optJSONArray("processes"))
                .filter { it.optBoolean("shouldBeRunning") && !it.optBoolean("running") }.map { it.optString("name") }
            if (failed.isNotEmpty()) notices.add(CarDeviceNotice("processes", "Openpilot error", failed.take(3).joinToString(", "), error = true))
            if (!started) for (alert in rows(payload.optJSONArray("offroadAlerts")).sortedByDescending { it.optInt("severity") }) {
                notices.add(CarDeviceNotice(alert.optString("key"), title(alert.optString("key")), alert.optString("text"), alert.optInt("severity") > 0))
            }
            if (started && notices.none { it.id == "driving" }) rows(services.optJSONArray("onroadEvents")).firstOrNull {
                !it.optBoolean("userDisable") && !it.optString("name").startsWith("calibration") &&
                    listOf("immediateDisable", "softDisable", "noEntry", "permanent").any { field -> it.optBoolean(field) }
            }?.let { notices.add(CarDeviceNotice("onroad", "Openpilot unavailable", title(it.optString("name")))) }
            services.optJSONObject("extrinsicsCalibration")?.let { calibration ->
                val status = calibration.optString("calStatus")
                if (status.isNotBlank() && status != "calibrated") {
                    val progress = calibration.optDouble("calPerc")
                    notices.add(CarDeviceNotice("calibration", if (status == "invalid") "Calibration error" else "Calibrating",
                        if (status == "invalid") "Reset calibration before driving" else if (progress.isFinite()) "${progress.toInt().coerceIn(0, 100)}% complete" else "Drive to complete calibration", status == "invalid"))
                }
            }
            val software = payload.optJSONObject("software") ?: payload.optJSONObject("params")
            if ((software?.optInt("UpdateFailedCount") ?: 0) > 0 && notices.none { it.id == "Offroad_UpdateFailed" })
                notices.add(CarDeviceNotice("update", "Software update failed", "Open Software on your phone for details", error = true))
            return notices
        }
    }
}
