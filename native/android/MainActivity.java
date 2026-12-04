package ai.asius.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.lifecycle.Lifecycle;
import ai.asius.app.core.DeviceSession;
import com.getcapacitor.BridgeActivity;
import kotlin.Unit;
import kotlin.jvm.functions.Function0;

public class MainActivity extends BridgeActivity {
    private final Object sessionOwner = new Object();
    private Function0<Unit> stopObserving;
    private final ActivityResultLauncher<String> notificationPermission = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(), granted -> {
            if (granted) DeviceSession.get(this).refreshBackgroundNotification();
        });
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DeviceSessionPlugin.class);
        registerPlugin(AppearancePlugin.class);
        registerPlugin(LocalVideoWifiPlugin.class);
        super.onCreate(savedInstanceState);
        stopObserving = DeviceSession.get(this).observe(event -> {
            String type = event.optString("type");
            if ("transport".equals(type) || "snapshot".equals(type)) runOnUiThread(this::requestConnectionNotification);
            return Unit.INSTANCE;
        });
    }
    @Override public void onPostResume() {
        super.onPostResume();
        requestConnectionNotification();
    }
    private void requestConnectionNotification() {
        if (Build.VERSION.SDK_INT < 33 || !getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)
            || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        DeviceSession session = DeviceSession.get(this);
        org.json.JSONObject bluetooth = session.snapshot().optJSONObject("bluetooth");
        if (!session.getPhoneSessionOpen() || bluetooth == null || !bluetooth.optBoolean("connected")) return;
        android.content.SharedPreferences preferences = getPreferences(MODE_PRIVATE);
        if (preferences.getBoolean("connectionNotificationRequested", false)) return;
        preferences.edit().putBoolean("connectionNotificationRequested", true).apply();
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
    }
    @Override public void onStart() {
        super.onStart();
        ai.asius.app.core.DeviceSession.get(this).activityStarted(sessionOwner);
    }
    @Override public void onStop() {
        ai.asius.app.core.DeviceSession.get(this).activityStopped(sessionOwner, isChangingConfigurations());
        super.onStop();
    }
    @Override public void onDestroy() {
        if (stopObserving != null) stopObserving.invoke();
        ai.asius.app.core.DeviceSession.get(this).activityDestroyed(sessionOwner, isFinishing());
        super.onDestroy();
    }
}
