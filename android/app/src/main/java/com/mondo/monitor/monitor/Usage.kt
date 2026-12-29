package com.mondo.monitor.monitor

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import com.mondo.monitor.core.iso
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class RawEvent(val type: Type, val pkg: String, val activity: String, val at: Long) {
    enum class Type { RESUMED, PAUSED, SCREEN_ON, SCREEN_OFF }
}

data class Session(val kind: String, val pkg: String, val start: Long, val end: Long, val day: String)
data class UsageResult(val sessions: List<Session>, val cursor: Long)

/**
 * Turns Android's resume/pause log into sessions, cut at local midnight so each belongs to one day.
 * Sessions still running at [to] are included up to that point, and the returned cursor goes back to
 * the earliest of them, so the next run reports the same session again with its longer duration.
 */
fun buildSessions(events: List<RawEvent>, from: Long, to: Long, zone: ZoneId): UsageResult {
    val out = mutableListOf<Session>()
    val openApps = mutableMapOf<String, Long>()
    val resumed = mutableMapOf<String, MutableSet<String>>()
    var screenOn: Long? = null

    fun emit(kind: String, pkg: String, start: Long, end: Long) {
        var s = start
        while (s < end) {
            val date = Instant.ofEpochMilli(s).atZone(zone).toLocalDate()
            val cut = minOf(end, date.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli())
            // Shorter flashes are launchers and transitions, not use.
            if (cut - s >= 1000 || cut < end) out += Session(kind, pkg, s, cut, date.toString())
            s = cut
        }
    }
    fun closeApp(pkg: String, at: Long) {
        openApps.remove(pkg)?.let { emit("app", pkg, it, at) }
        resumed.remove(pkg)
    }

    for (e in events.sortedBy { it.at }) {
        if (e.at < from || e.at > to) continue
        when (e.type) {
            RawEvent.Type.RESUMED -> {
                openApps.getOrPut(e.pkg) { e.at }
                resumed.getOrPut(e.pkg) { mutableSetOf() } += e.activity
            }
            RawEvent.Type.PAUSED -> resumed[e.pkg]?.let { set ->
                set -= e.activity
                if (set.isEmpty()) closeApp(e.pkg, e.at)
            }
            RawEvent.Type.SCREEN_ON -> if (screenOn == null) screenOn = e.at
            RawEvent.Type.SCREEN_OFF -> {
                openApps.keys.toList().forEach { closeApp(it, e.at) }
                screenOn?.let { emit("screen", "", it, e.at) }
                screenOn = null
            }
        }
    }
    openApps.forEach { (pkg, start) -> emit("app", pkg, start, to) }
    screenOn?.let { emit("screen", "", it, to) }
    return UsageResult(out, listOfNotNull(openApps.values.minOrNull(), screenOn).minOrNull() ?: to)
}

class UsageCollector(private val ctx: Context) {
    fun collect(from: Long, to: Long, zone: ZoneId): UsageResult {
        val raw = ctx.getSystemService(UsageStatsManager::class.java).queryEvents(from, to) ?: return UsageResult(emptyList(), from)
        val e = UsageEvents.Event()
        val list = mutableListOf<RawEvent>()
        while (raw.hasNextEvent()) {
            raw.getNextEvent(e)
            val type = when (e.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> RawEvent.Type.RESUMED
                UsageEvents.Event.ACTIVITY_PAUSED -> RawEvent.Type.PAUSED
                UsageEvents.Event.SCREEN_INTERACTIVE -> RawEvent.Type.SCREEN_ON
                UsageEvents.Event.SCREEN_NON_INTERACTIVE -> RawEvent.Type.SCREEN_OFF
                else -> continue
            }
            list += RawEvent(type, e.packageName.orEmpty(), e.className.orEmpty(), e.timeStamp)
        }
        val home = launchers()
        val r = buildSessions(list, from, to, zone)
        return r.copy(sessions = r.sessions.filter { it.pkg !in home })
    }

    private fun launchers(): Set<String> = ctx.packageManager
        .queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY)
        .map { it.activityInfo.packageName }.toSet()

    /** Apps with a launcher icon. */
    fun installedApps(): JsonArray {
        val pm = ctx.packageManager
        val seen = mutableSetOf<String>()
        return buildJsonArray {
            for (r in pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) {
                val pkg = r.activityInfo.packageName
                if (!seen.add(pkg)) continue
                val info = runCatching { pm.getPackageInfo(pkg, 0) }.getOrNull() ?: continue
                add(buildJsonObject {
                    put("package", pkg)
                    put("label", (info.applicationInfo?.loadLabel(pm)?.toString() ?: pkg).take(200))
                    put("version", info.versionName.orEmpty().take(100))
                    // Preinstalled apps carry a 2009 build date; that is not an install date.
                    if (info.firstInstallTime > RECENT) put("installedAt", iso(info.firstInstallTime))
                    if (info.lastUpdateTime > RECENT) put("updatedAt", iso(info.lastUpdateTime))
                })
            }
        }
    }

    private companion object { const val RECENT = 1_577_923_200_000L }
}
