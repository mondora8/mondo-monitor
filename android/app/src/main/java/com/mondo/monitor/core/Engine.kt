package com.mondo.monitor.core

import android.content.Context
import android.os.Build
import com.mondo.monitor.BuildConfig
import com.mondo.monitor.monitor.MediaSync
import com.mondo.monitor.monitor.PermissionReader
import com.mondo.monitor.monitor.Schedule
import com.mondo.monitor.monitor.UsageCollector
import com.mondo.monitor.monitor.battery
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

enum class Link { OFFLINE, CONNECTING, ONLINE }

fun iso(ms: Long): String = Instant.ofEpochMilli(ms).toString()

/** The one place that knows whether anything may be collected, and moves it to the server. */
class Engine(val ctx: Context, vault: Vault, private val runService: Boolean = true) {
    val store = Store(ctx, vault)
    val outbox = Outbox(ctx, vault)
    val api = Api(store, ::onRemoved)
    val permissions = PermissionReader(ctx)
    val media = MediaSync(this)
    private val usage = UsageCollector(ctx)

    val link = MutableStateFlow(Link.OFFLINE)

    /** Goes up whenever something the screen shows may have changed. */
    val changes = MutableStateFlow(0)
    fun touch() = changes.update { it + 1 }

    private val syncing = Mutex()

    val registered get() = store.deviceId != null
    fun monitoring() = monitoringState(store.consent, permissions.read())

    // ---- registration
    suspend fun enroll(address: String, code: String) {
        val server = normaliseServer(address)
        val r = api.enroll(server, buildJsonObject {
            put("code", code.trim()); put("manufacturer", Build.MANUFACTURER); put("model", Build.MODEL)
            put("androidVersion", Build.VERSION.RELEASE); put("sdkInt", Build.VERSION.SDK_INT); put("appVersion", BuildConfig.VERSION_NAME)
        })
        store.clear()
        store.server = server
        store.refresh = r.str("refreshToken")
        store.access = r.str("accessToken")
        store.config = json.decodeFromJsonElement(r["config"]!!)
        store.deviceId = r.str("deviceId")
        touch()
    }

    /** The administrator removed this phone, or its sign-in is no longer valid. */
    private fun onRemoved() {
        stopCollecting()
        store.clear()
        outbox.forgetMedia()
        touch()
    }

    // ---- consent
    suspend fun activate(f: Features, existingMedia: Boolean) {
        val before = store.consent
        flushWithdrawal()
        val now = System.currentTimeMillis()
        api.call("POST", "/consent", buildJsonObject {
            put("features", json.encodeToJsonElement(f))
            put("noticeVersion", Notice.VERSION)
            put("notice", Notice.text(f, existingMedia))
            put("permissions", json.encodeToJsonElement(permissions.read()))
        })
        // Nothing from before this moment is collected.
        if (before?.activity != true) store.usageCursor = now
        if (before?.gallery != true) store.gallerySince = now
        store.existingMedia = existingMedia
        store.appsSentAt = 0
        store.consent = f
        outbox.keepOnly(f)
        event(if (before == null) "monitoring_started" else "sharing_changed")
        if (runService) Schedule.start(ctx)
        touch()
    }

    /** Collection ends here and now, with or without a connection. Telling the server follows. */
    suspend fun deactivate() {
        store.withdrawalPending = true
        stopCollecting()
        touch()
        try {
            flushWithdrawal()
        } catch (_: IOException) {
            Schedule.retryWithdrawal(ctx)
        }
        touch()
    }

    private fun stopCollecting() {
        store.consent = null
        store.lastLocation = null
        outbox.keepOnly(null)
        if (runService) Schedule.stop(ctx)
        link.value = Link.OFFLINE
    }

    suspend fun flushWithdrawal() {
        if (!store.withdrawalPending) return
        api.call("POST", "/consent/withdraw")
        store.withdrawalPending = false
    }

    suspend fun unregister() {
        api.call("POST", "/unregister")
        onRemoved()
    }

    // ---- data
    private fun queue(feature: String, type: String, at: Long, id: String = UUID.randomUUID().toString(), more: JsonObjectBuilder.() -> Unit) {
        outbox.add(id, feature, buildJsonObject { put("type", type); put("id", id); put("at", iso(at)); more() })
    }

    fun event(name: String, detail: String? = null) {
        if (store.consent?.activity != true) return
        val now = System.currentTimeMillis()
        queue("activity", "event", now) { put("name", name); put("day", dayOf(now)); if (detail != null) put("detail", detail.take(500)) }
    }

    fun location(lat: Double, lng: Double, accuracy: Float?, at: Long) {
        if (store.consent?.location != true) return
        store.lastLocation = LastLocation(lat, lng, at)
        queue("location", "location", at) {
            put("lat", lat); put("lng", lng)
            if (accuracy != null) put("accuracy", accuracy)
            battery(ctx).first?.let { put("battery", it) }
        }
        touch()
    }

    fun typedText(field: String, text: String) {
        if (store.consent?.text != true || !permissions.read().text) return
        queue("text", "text", System.currentTimeMillis()) { put("app", ctx.packageName); put("field", field.take(80)); put("text", text.take(10_000)) }
    }

    fun status(): JsonObject = buildJsonObject {
        val (level, charging) = battery(ctx)
        if (level != null) put("battery", level)
        put("charging", charging)
        put("permissions", json.encodeToJsonElement(permissions.read()))
        put("androidVersion", Build.VERSION.RELEASE)
        put("appVersion", BuildConfig.VERSION_NAME)
    }

    private fun collectUsage() {
        if (store.consent?.activity != true || !permissions.read().activity) return
        val now = System.currentTimeMillis()
        val r = usage.collect(store.usageCursor, now, ZoneId.systemDefault())
        for (s in r.sessions) {
            // Same start, same id: a session that has grown replaces its shorter version in the queue.
            val id = UUID.nameUUIDFromBytes("${s.kind}|${s.pkg}|${s.start}".toByteArray()).toString()
            queue("activity", "session", s.start, id) { put("kind", s.kind); put("package", s.pkg); put("day", s.day); put("endedAt", iso(s.end)) }
        }
        store.usageCursor = r.cursor
    }

    /** Collects app usage and sends everything queued. Throws if the server cannot be reached. */
    suspend fun sync(collect: Boolean = true) = withContext(Dispatchers.IO) {
        syncing.withLock {
            flushWithdrawal()
            if (store.consent == null) return@withLock
            if (collect) collectUsage()
            val now = System.currentTimeMillis()
            var apps = if (collect && store.consent?.activity == true && now - store.appsSentAt > 6 * 3600_000L) usage.installedApps() else null
            do {
                val batch = outbox.next(200)
                if (batch.isEmpty() && apps == null) break
                val list = apps
                api.call("POST", "/sync", buildJsonObject {
                    put("items", buildJsonArray { batch.forEach { i -> i.body?.let(::add) } })
                    if (list != null) put("apps", list)
                })
                // Refused items are dropped as well: the server's no (consent, format) is final.
                outbox.remove(batch)
                if (apps != null) { store.appsSentAt = now; apps = null }
            } while (batch.size == 200)
            store.lastSync = System.currentTimeMillis()
        }
        touch()
    }

    val checksIn get() = store.config.checkInSec > 0

    @Volatile private var checkedInAt = 0L

    /** True when the live link has not been in touch for an idle interval, so background work should be. */
    fun checkInDue() = System.currentTimeMillis() - checkedInAt > (store.config.idleCheckInSec - 60) * 1000L

    /**
     * [nextSec] promises the next check-in, which is what "online" means on servers without a live connection.
     * Returns true when the administrator asked for the latest data.
     */
    suspend fun reportStatus(nextSec: Int? = null): Boolean {
        val r = api.call("POST", "/status", JsonObject(status() + (nextSec?.let { mapOf("nextSec" to JsonPrimitive(it)) } ?: emptyMap())))
        if (nextSec != null) checkedInAt = System.currentTimeMillis()
        r["config"]?.let { applyConfig(json.decodeFromJsonElement(it)) }
        return (r["sync"] as? JsonPrimitive)?.booleanOrNull == true
    }

    fun applyConfig(c: DeviceConfig) {
        if (c == store.config) return
        store.config = c
        touch()
    }

    suspend fun summary(): Summary = json.decodeFromJsonElement(api.call("GET", "/summary"))

    suspend fun deleteCollected() {
        api.call("DELETE", "/data?category=all")
        outbox.keepOnly(null)
        // Deleted media must not come straight back on the next upload run.
        store.gallerySince = System.currentTimeMillis()
        store.existingMedia = false
        touch()
    }

    companion object {
        fun dayOf(ms: Long, zone: ZoneId = ZoneId.systemDefault()) = Instant.ofEpochMilli(ms).atZone(zone).toLocalDate().toString()

        fun normaliseServer(input: String): String {
            val s = input.trim()
            val url = (if ("://" in s) s else "https://$s").trimEnd('/')
            val ok = url.startsWith("https://") || (BuildConfig.DEBUG && url.startsWith("http://"))
            if (!ok) throw IllegalArgumentException("The server address must start with https://")
            if (runCatching { java.net.URI(url).host }.getOrNull() == null) throw IllegalArgumentException("This is not a valid server address")
            return url
        }
    }
}
