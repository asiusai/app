package ai.asius.app.car

import android.content.Context
import com.mapbox.common.MapboxOptions

/** The native SDK owns resource requests, caching and usage accounting. This token has public read scopes only. */
internal object CarMapResources {
    private var installed = false
    @Synchronized fun install(context: Context) {
        if (installed) return
        val token = context.getString(ai.asius.app.R.string.mapbox_access_token)
        require(token.startsWith("pk.")) { "Native Mapbox public token is missing" }
        MapboxOptions.accessToken = token
        installed = true
    }
}
