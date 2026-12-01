package ai.asius.app;

import android.content.res.Configuration;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Appearance")
public class AppearancePlugin extends Plugin {
    private JSObject appearance() {
        JSObject result = new JSObject();
        int mode = getContext().getResources().getConfiguration().uiMode;
        result.put("dark", (mode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
        return result;
    }

    @PluginMethod public void getSystemTheme(PluginCall call) {
        call.resolve(appearance());
    }

    @Override public void handleOnConfigurationChanged(Configuration configuration) {
        notifyListeners("change", appearance());
    }

    @Override protected void handleOnResume() {
        notifyListeners("change", appearance());
    }
}
