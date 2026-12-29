package com.mondo.monitor.monitor

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import com.mondo.monitor.core.Permissions

/** Uses Android's own location service, so it also works on phones without Google Play services. */
class LocationTracker(ctx: Context, private val onLocation: (Location) -> Unit) {
    private val manager = ctx.getSystemService(LocationManager::class.java)
    private var running: Pair<String, Int>? = null
    private var last = 0L
    val active get() = running != null

    private val listener = object : LocationListenerCompat {
        override fun onLocationChanged(location: Location) {
            val now = System.currentTimeMillis()
            // GPS and network both report; keep one position per interval.
            if (now - last < (running?.second ?: 0) * 800L) return
            last = now
            onLocation(location)
        }
    }

    /** Starts, restarts with new settings, or stops, so that tracking matches [level] and [intervalSec]. */
    @SuppressLint("MissingPermission")
    fun update(level: String, intervalSec: Int) {
        val want = if (level == Permissions.NONE) null else level to intervalSec
        if (want == running) return
        LocationManagerCompat.removeUpdates(manager, listener)
        running = null
        if (want == null) return
        val providers = manager.allProviders.let { all ->
            if (Build.VERSION.SDK_INT >= 31 && LocationManager.FUSED_PROVIDER in all) listOf(LocationManager.FUSED_PROVIDER)
            else listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { it in all && (level == Permissions.PRECISE || it != LocationManager.GPS_PROVIDER) }
        }
        val request = LocationRequestCompat.Builder(intervalSec * 1000L)
            .setQuality(if (level == Permissions.PRECISE) LocationRequestCompat.QUALITY_HIGH_ACCURACY else LocationRequestCompat.QUALITY_LOW_POWER)
            .setMinUpdateIntervalMillis(intervalSec * 800L)
            .build()
        try {
            for (p in providers) LocationManagerCompat.requestLocationUpdates(manager, p, request, listener, Looper.getMainLooper())
            if (providers.isNotEmpty()) running = want
        } catch (_: SecurityException) {
            LocationManagerCompat.removeUpdates(manager, listener)
        }
    }

    fun stop() = update(Permissions.NONE, 0)
}
