package com.mondo.monitor.core

import android.util.Base64
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

class ApiException(val status: Int, val code: String, message: String) : Exception(message)

fun JsonObject.str(k: String) = (this[k] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content

class Api(private val store: Store, private val onRemoved: () -> Unit) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(30, TimeUnit.SECONDS)
        .build()
    private val refreshing = Mutex()

    private suspend fun raw(server: String, method: String, path: String, body: JsonObject?, token: String?): JsonObject = withContext(Dispatchers.IO) {
        val payload = body?.toString()?.toRequestBody("application/json".toMediaType())
            ?: if (method == "GET" || method == "DELETE") null else "{}".toRequestBody("application/json".toMediaType())
        val req = Request.Builder().url("$server/api/device$path").method(method, payload)
            .apply { if (token != null) header("Authorization", "Bearer $token") }.build()
        http.newCall(req).execute().use { r ->
            val text = r.body.string()
            val o = if (text.isBlank()) JsonObject(emptyMap()) else runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
            if (!r.isSuccessful) throw ApiException(r.code, o?.str("error") ?: "http_${r.code}", o?.str("message") ?: "The server answered ${r.code}")
            o ?: throw ApiException(r.code, "not_mondo", "This address does not answer like a Mondo Monitor server")
        }
    }

    /** A token good for at least another minute, renewed first when needed. */
    suspend fun freshToken(rejected: String? = null): String = refreshing.withLock {
        store.access?.takeIf { it != rejected && expiresAt(it) - 60_000 > System.currentTimeMillis() }?.let { return it }
        val server = store.server ?: throw ApiException(401, "unregistered", "This phone is not registered")
        val refresh = store.refresh ?: return removed()
        val r = try {
            raw(server, "POST", "/refresh", buildJsonObject { put("refreshToken", refresh) }, null)
        } catch (e: ApiException) {
            if (e.code == "invalid_refresh") removed()
            throw e
        }
        store.refresh = r.str("refreshToken")
        store.access = r.str("accessToken")
        r.str("accessToken")!!
    }

    private fun removed(): Nothing {
        onRemoved()
        throw ApiException(410, "device_removed", "This phone is no longer registered")
    }

    private fun expiresAt(jwt: String) = runCatching {
        val claims = String(Base64.decode(jwt.split(".")[1], Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP))
        json.parseToJsonElement(claims).jsonObject["exp"]!!.jsonPrimitive.long * 1000
    }.getOrDefault(0L)

    suspend fun call(method: String, path: String, body: JsonObject? = null): JsonObject {
        val server = store.server ?: throw ApiException(401, "unregistered", "This phone is not registered")
        val token = freshToken()
        try {
            return try {
                raw(server, method, path, body, token)
            } catch (e: ApiException) {
                if (e.status != 401) throw e
                raw(server, method, path, body, freshToken(rejected = token))
            }
        } catch (e: ApiException) {
            if (e.code == "device_removed") onRemoved()
            throw e
        }
    }

    suspend fun enroll(server: String, body: JsonObject) = raw(server, "POST", "/enroll", body, null)

    /** Straight to storage with a signed link and the headers it asks for. No Mondo token goes along. */
    suspend fun upload(target: JsonObject, body: RequestBody) = withContext(Dispatchers.IO) {
        val client = http.newBuilder().writeTimeout(5, TimeUnit.MINUTES).readTimeout(2, TimeUnit.MINUTES).build()
        val req = Request.Builder().url(target.str("url")!!).put(body)
        (target["headers"] as? JsonObject)?.forEach { (k, v) -> req.header(k, v.jsonPrimitive.content) }
        client.newCall(req.build()).execute().use {
            if (!it.isSuccessful) throw IOException("Storage answered ${it.code}")
        }
    }
}
