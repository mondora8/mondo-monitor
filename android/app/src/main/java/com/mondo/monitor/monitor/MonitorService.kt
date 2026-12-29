package com.mondo.monitor.monitor

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.MediaStore
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.mondo.monitor.R
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.Monitoring
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.core.monitoringState
import com.mondo.monitor.engine
import com.mondo.monitor.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

const val CHANNEL = "monitoring"
private const val NOTE_ID = 1

fun createChannel(ctx: Context) = NotificationManagerCompat.from(ctx).createNotificationChannel(
    NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
        .setName("Monitoring status").setDescription("Shown the whole time this phone shares data").setShowBadge(false).build())

/** Heading and text of the ongoing notification: only what is really being shared at this moment. */
fun notificationText(consent: Features?, p: Permissions, locationRunning: Boolean, locationPaused: Boolean = false): Pair<String, String> {
    if (consent == null || (monitoringState(consent, p) == Monitoring.BLOCKED && !locationPaused)) return "Monitoring is not working" to "Permissions are missing. Tap to fix or stop."
    val on = buildList {
        if (consent.location && locationRunning) add("location")
        if (consent.activity && p.activity) add("app activity")
        if (consent.gallery && p.gallery != Permissions.NONE) add("gallery")
        if (consent.text && p.text) add("typed text")
    }
    val title = if ("location" in on) "Sharing this phone's location" else "Mondo Monitor is on"
    val paused = if (consent.location && locationPaused) " Open the app to resume location." else ""
    return title to (if (on.isEmpty()) "Connected." else "Shared with your administrator: ${on.joinToString()}.") + paused
}

/** Runs only while the person shares data, and always with its notification. */
class MonitorService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val main = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val app get() = applicationContext.engine
    private lateinit var tracker: LocationTracker
    private lateinit var live: LiveLink
    private var locationAllowedHere = false
    private var started = false
    private var shown: Pair<String, String>? = null

    private val mediaObserver = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = Schedule.media(this@MonitorService)
    }
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = live.hurry()
    }

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { if (app.checksIn) live.hurry() }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        createChannel(this)
        if (!goForeground() || app.store.consent == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!started) begin()
        refresh()
        return START_STICKY
    }

    /**
     * The location type is only allowed when the app is on screen or has "Allow all the time". After a
     * reboot without that, the service still runs, and says that location is waiting for the app to be opened.
     */
    private fun goForeground(): Boolean {
        val special = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        val location = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        val wantsLocation = app.store.consent?.location == true && app.permissions.locationGranted() != Permissions.NONE
        app.permissions.locationPaused = false
        if (wantsLocation && (app.permissions.backgroundLocation() || MainActivity.visible || locationAllowedHere)) {
            try {
                ServiceCompat.startForeground(this, NOTE_ID, notification(), special or location)
                locationAllowedHere = true
                return true
            } catch (_: SecurityException) {
                // Not allowed from here; carry on without it.
            } catch (_: IllegalStateException) {
                return false
            }
        }
        locationAllowedHere = false
        app.permissions.locationPaused = wantsLocation
        return try {
            ServiceCompat.startForeground(this, NOTE_ID, notification(), special)
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun begin() {
        started = true
        tracker = LocationTracker(this) { l ->
            app.location(l.latitude, l.longitude, if (l.hasAccuracy()) l.accuracy else null, l.time)
            // With check-ins, points travel in batches. They keep the time they were taken.
            if (!app.checksIn) push(collect = false)
        }
        val power = getSystemService(PowerManager::class.java)
        live = LiveLink(app, scope, power::isInteractive) { push(collect = true); Schedule.media(this) }
        live.start()
        contentResolver.registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, mediaObserver)
        contentResolver.registerContentObserver(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, mediaObserver)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networkCallback)
        ContextCompat.registerReceiver(this, screenReceiver, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_SCREEN_OFF) }, ContextCompat.RECEIVER_NOT_EXPORTED)
        scope.launch {
            var n = 0
            while (true) {
                delay(30_000)
                main.launch { refresh() }
                live.sendStatus()
                if (++n % 4 == 0 && !app.checksIn) push(collect = true)
            }
        }
        main.launch { app.changes.drop(1).collect { refresh() } }
    }

    private fun push(collect: Boolean) = scope.launch { runCatching { app.sync(collect) } }

    /** Permissions can change at any time in Android's settings, so everything is matched to them again. */
    private fun refresh() {
        val consent = app.store.consent ?: return stopSelf()
        val p = app.permissions.read()
        val level = if (consent.location && locationAllowedHere) p.location else Permissions.NONE
        tracker.update(level, app.store.config.locationIntervalSec)
        val text = notificationText(consent, p, tracker.active, app.permissions.locationPaused)
        // Android 14 lets people swipe this away; it comes back while data is being shared.
        val gone = getSystemService(NotificationManager::class.java).activeNotifications.none { it.id == NOTE_ID }
        if (text != shown || gone) {
            shown = text
            getSystemService(NotificationManager::class.java).notify(NOTE_ID, notification())
            live.statusChanged()
        }
    }

    private fun notification(): Notification {
        val (title, text) = notificationText(app.store.consent, app.permissions.read(), started && tracker.active, app.permissions.locationPaused)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_status).setColor(0xFF0B6E69.toInt())
            .setContentTitle(title).setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true).setOnlyAlertOnce(true).setSilent(true).setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open).addAction(0, "Open to change or stop", open)
            .build()
    }

    override fun onDestroy() {
        app.permissions.locationPaused = false
        if (started) {
            tracker.stop()
            live.stop()
            unregisterReceiver(screenReceiver)
            contentResolver.unregisterContentObserver(mediaObserver)
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        }
        scope.cancel()
        main.cancel()
        super.onDestroy()
    }
}
