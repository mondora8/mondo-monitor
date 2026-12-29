package com.mondo.monitor.core

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.serialization.json.Json

val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }

class Store(ctx: Context, private val vault: Vault) {
    private val p: SharedPreferences = ctx.getSharedPreferences("mondo", Context.MODE_PRIVATE)

    private fun string(k: String) = p.getString(k, null)
    private fun put(k: String, v: String?) = p.edit(commit = true) { if (v == null) remove(k) else putString(k, v) }

    var server: String? get() = string("server"); set(v) = put("server", v)
    var deviceId: String? get() = string("device"); set(v) = put("device", v)
    var access: String? get() = string("access")?.let(vault::open); set(v) = put("access", v?.let(vault::seal))
    var refresh: String? get() = string("refresh")?.let(vault::open); set(v) = put("refresh", v?.let(vault::seal))

    /** Null means the person has not agreed, or has stopped. Everything that collects checks this first. */
    var consent: Features?
        get() = string("consent")?.let { runCatching { json.decodeFromString<Features>(it) }.getOrNull() }
        set(v) = put("consent", v?.let { json.encodeToString(Features.serializer(), it) })
    var withdrawalPending: Boolean
        get() = p.getBoolean("withdraw", false)
        set(v) = p.edit(commit = true) { putBoolean("withdraw", v) }

    var config: DeviceConfig
        get() = string("config")?.let { runCatching { json.decodeFromString<DeviceConfig>(it) }.getOrNull() } ?: DeviceConfig()
        set(v) = put("config", json.encodeToString(DeviceConfig.serializer(), v))
    var lastLocation: LastLocation?
        get() = string("where")?.let(vault::open)?.let { runCatching { json.decodeFromString<LastLocation>(it) }.getOrNull() }
        set(v) = put("where", v?.let { vault.seal(json.encodeToString(LastLocation.serializer(), it)) })

    private fun long(k: String) = p.getLong(k, 0)
    private fun put(k: String, v: Long) = p.edit { putLong(k, v) }
    var usageCursor: Long get() = long("usageCursor"); set(v) = put("usageCursor", v)
    var gallerySince: Long get() = long("gallerySince"); set(v) = put("gallerySince", v)
    var lastSync: Long get() = long("lastSync"); set(v) = put("lastSync", v)
    var appsSentAt: Long get() = long("appsSentAt"); set(v) = put("appsSentAt", v)

    var existingMedia: Boolean get() = p.getBoolean("existingMedia", false); set(v) = p.edit { putBoolean("existingMedia", v) }
    var wifiOnly: Boolean get() = p.getBoolean("wifiOnly", true); set(v) = p.edit { putBoolean("wifiOnly", v) }

    fun clear() = p.edit(commit = true) { clear() }
}
