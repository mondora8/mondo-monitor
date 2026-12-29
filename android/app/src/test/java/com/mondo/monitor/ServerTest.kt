package com.mondo.monitor

import android.Manifest.permission as P
import android.app.AppOpsManager
import android.app.Application
import android.content.Context
import android.os.Looper
import android.os.Process
import android.provider.Settings
import androidx.test.core.app.ApplicationProvider
import com.mondo.monitor.core.AesVault
import com.mondo.monitor.core.ApiException
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.Link
import com.mondo.monitor.core.json
import com.mondo.monitor.monitor.LiveLink
import com.mondo.monitor.monitor.createChannel
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Runs the app's real engine against a real backend. Skipped unless MONDO_TEST_SERVER is set:
 *   MONDO_TEST_SERVER="http://localhost:8080 owner@example.com password" ./gradlew testDebugUnitTest
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class ServerTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val http = OkHttpClient()
    private lateinit var base: String
    private lateinit var token: String
    private lateinit var engine: Engine

    private fun admin(method: String, path: String, body: String? = null): JsonElement {
        val r = Request.Builder().url("$base/api$path").method(method, body?.toRequestBody("application/json".toMediaType()))
        if (::token.isInitialized) r.header("Authorization", "Bearer $token")
        return http.newCall(r.build()).execute().use { val t = it.body.string(); check(it.isSuccessful) { t }; json.parseToJsonElement(t.ifBlank { "null" }) }
    }
    private fun JsonElement.s(k: String) = jsonObject[k]!!.jsonPrimitive.content
    private fun device() = admin("GET", "/devices/${engine.store.deviceId}")

    private fun allow(on: Boolean = true) {
        val perms = arrayOf(P.POST_NOTIFICATIONS, P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION, P.READ_MEDIA_IMAGES, P.READ_MEDIA_VIDEO)
        shadowOf(ctx as Application).run { if (on) grantPermissions(*perms) else denyPermissions(*perms) }
        shadowOf(ctx.getSystemService(android.app.NotificationManager::class.java)).setNotificationsEnabled(on)
        shadowOf(ctx.getSystemService(AppOpsManager::class.java)).setMode(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName, if (on) AppOpsManager.MODE_ALLOWED else AppOpsManager.MODE_IGNORED)
        Settings.Secure.putString(ctx.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD, if (on) "${ctx.packageName}/.keyboard.MondoKeyboard" else "other/.Ime")
        shadowOf(ctx.getSystemService(android.location.LocationManager::class.java)).setLocationEnabled(true)
    }

    @Before fun register() = runBlocking {
        assumeNotNull(System.getenv("MONDO_TEST_SERVER"))
        val (b, email, password) = System.getenv("MONDO_TEST_SERVER")!!.split(" ", limit = 3)
        base = b
        token = admin("POST", "/auth/login", """{"email":"$email","password":"$password"}""").s("accessToken")
        createChannel(ctx)
        allow()
        val key = SecretKeySpec(ByteArray(32) { it.toByte() }, "AES")
        engine = Engine(ctx, AesVault { key }, runService = false)
        engine.enroll(base, admin("POST", "/enrollments", """{"name":"Robolectric phone"}""").s("code"))
    }

    @Test fun `consent, data, stop and unregister`() = runBlocking {
        engine.location(1.0, 2.0, 5f, System.currentTimeMillis())
        assertEquals("nothing is queued before consent", 0, engine.outbox.size())
        assertEquals("inactive", device().s("monitoring"))

        engine.activate(Features(activity = true, text = true, gallery = true, location = true), false)
        assertEquals("active", device().s("monitoring"))
        engine.location(41.3874, 2.1686, 7f, System.currentTimeMillis())
        engine.typedText("Message", "Hello from the keyboard")
        engine.sync()
        assertEquals(0, engine.outbox.size())
        val id = engine.store.deviceId
        assertEquals("Hello from the keyboard", admin("GET", "/devices/$id/text").jsonArray[0].s("text"))
        val loc = admin("GET", "/devices/$id/locations?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z").jsonObject["last"]!!
        assertEquals("41.3874", loc.s("lat"))
        assertEquals(1, engine.summary().location)

        allow(false)
        engine.reportStatus()
        assertEquals("blocked", device().s("monitoring"))
        allow()

        engine.deactivate()
        assertNull(engine.store.consent)
        assertFalse(engine.store.withdrawalPending)
        assertEquals("inactive", device().s("monitoring"))
        engine.location(1.0, 2.0, 5f, System.currentTimeMillis())
        assertEquals(0, engine.outbox.size())

        engine.unregister()
        assertFalse(engine.registered)
        assertTrue((admin("GET", "/devices") as JsonArray).none { it.s("id") == id })
    }

    @Test fun `live link goes online, takes settings, and resets when the device is removed`() = runBlocking {
        engine.activate(Features(location = true), false)
        val scope = CoroutineScope(Dispatchers.Default + Job())
        val link = LiveLink(engine, scope) {}
        link.start()
        withTimeout(10_000) { engine.link.first { it == Link.ONLINE } }
        withTimeout(5_000) { while (device().s("online") != "true") delay(50) }
        admin("PATCH", "/devices/${engine.store.deviceId}", """{"locationIntervalSec":120}""")
        withTimeout(5_000) { while (engine.store.config.locationIntervalSec != 120) delay(50) }
        admin("DELETE", "/devices/${engine.store.deviceId}")
        withTimeout(10_000) { while (engine.registered) { shadowOf(Looper.getMainLooper()).idle(); delay(50) } }
        assertNull(engine.store.consent)
        link.stop(); scope.cancel()
    }

    @Test fun `tokens renew, and stopping works without a connection`() = runBlocking {
        engine.store.access = null
        engine.reportStatus()
        engine.activate(Features(activity = true), false)
        val real = engine.store.server
        engine.store.server = "http://localhost:1"
        engine.deactivate()
        assertNull(engine.store.consent)
        assertTrue(engine.store.withdrawalPending)
        engine.store.server = real
        engine.sync()
        assertEquals("inactive", device().s("monitoring"))
        try { engine.enroll(base, "WRONG-CODE2"); error("accepted") } catch (e: ApiException) { assertEquals("bad_code", e.code) }
    }
}
