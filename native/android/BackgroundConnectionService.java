package ai.asius.app;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import ai.asius.app.core.DeviceSession;

/** Keeps an existing user-started Bluetooth session alive while the phone is locked. */
public class BackgroundConnectionService extends Service {
    private static final String CHANNEL = "device_connection";
    private static final int ID = 28352;
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        DeviceSession session = DeviceSession.get(this);
        if (intent != null && "stop".equals(intent.getAction())) {
            session.closePhoneSession(); stopSelf(); return START_NOT_STICKY;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && manager != null) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Device connection", NotificationManager.IMPORTANCE_LOW));
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, BackgroundConnectionService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification notification = builder.setSmallIcon(R.drawable.ic_stat_asius).setContentTitle(session.getConnectionDescription())
            .setContentText("Device connection active")
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null, "Disconnect", stop).build()).build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(ID, notification);
        } catch (RuntimeException error) {
            session.backgroundServiceStopped(); stopSelf(); return START_NOT_STICKY;
        }
        if (!session.getPhoneSessionOpen()) { stopSelf(); return START_NOT_STICKY; }
        return START_NOT_STICKY;
    }
    @Override public void onTaskRemoved(Intent rootIntent) { DeviceSession.get(this).closePhoneSession(); stopSelf(); }
    @Override public void onDestroy() { DeviceSession.get(this).backgroundServiceStopped(); super.onDestroy(); }
}
