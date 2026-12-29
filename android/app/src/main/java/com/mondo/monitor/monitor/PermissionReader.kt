package com.mondo.monitor.monitor

import android.Manifest.permission as P
import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.Process
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.mondo.monitor.core.Permissions

class PermissionReader(private val ctx: Context) {
    private fun has(p: String) = ContextCompat.checkSelfPermission(ctx, p) == PackageManager.PERMISSION_GRANTED

    /**
     * Without a visible notification nothing is collected, so everything reads as not permitted:
     * monitoring must never run without the person being able to see it.
     */
    fun read(): Permissions = if (!notifications()) Permissions() else Permissions(usageAccess(), keyboard(), gallery(), location())

    fun notifications(): Boolean {
        val m = NotificationManagerCompat.from(ctx)
        return m.areNotificationsEnabled() && m.getNotificationChannel(CHANNEL)?.importance != NotificationManagerCompat.IMPORTANCE_NONE
    }

    fun usageAccess(): Boolean {
        val ops = ctx.getSystemService(AppOpsManager::class.java)
        @Suppress("DEPRECATION")
        val mode = if (Build.VERSION.SDK_INT >= 29) ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        else ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        return mode == AppOpsManager.MODE_ALLOWED || (mode == AppOpsManager.MODE_DEFAULT && has(P.PACKAGE_USAGE_STATS))
    }

    fun keyboard() = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.startsWith("${ctx.packageName}/") == true

    fun gallery(): String = when {
        Build.VERSION.SDK_INT < 33 -> if (has(P.READ_EXTERNAL_STORAGE)) Permissions.FULL else Permissions.NONE
        has(P.READ_MEDIA_IMAGES) && has(P.READ_MEDIA_VIDEO) -> Permissions.FULL
        has(P.READ_MEDIA_IMAGES) || has(P.READ_MEDIA_VIDEO) || selectedOnly() -> Permissions.PARTIAL
        else -> Permissions.NONE
    }

    /** Android 14 and later: the person picked individual items rather than allowing everything. */
    fun selectedOnly() = Build.VERSION.SDK_INT >= 34 && has(P.READ_MEDIA_VISUAL_USER_SELECTED) && !has(P.READ_MEDIA_IMAGES) && !has(P.READ_MEDIA_VIDEO)

    /**
     * Set by the service when Android started it without location rights (after a reboot, unless the
     * person chose "Allow all the time"). Permission exists, but no position would arrive, so it reads as none.
     */
    @Volatile var locationPaused = false

    fun location(): String = if (locationPaused) Permissions.NONE else locationGranted()

    fun locationGranted(): String = when {
        !locationSwitchedOn() -> Permissions.NONE
        has(P.ACCESS_FINE_LOCATION) -> Permissions.PRECISE
        has(P.ACCESS_COARSE_LOCATION) -> Permissions.APPROXIMATE
        else -> Permissions.NONE
    }

    fun locationSwitchedOn() = LocationManagerCompat.isLocationEnabled(ctx.getSystemService(LocationManager::class.java))
    fun backgroundLocation() = Build.VERSION.SDK_INT < 29 || has(P.ACCESS_BACKGROUND_LOCATION)
}

/** Percentage (null if unknown) and whether the phone is charging. */
fun battery(ctx: Context): Pair<Int?, Boolean> {
    val i = ContextCompat.registerReceiver(ctx, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
    val level = i?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = i?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    return (if (level >= 0 && scale > 0) level * 100 / scale else null) to ((i?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0)
}
