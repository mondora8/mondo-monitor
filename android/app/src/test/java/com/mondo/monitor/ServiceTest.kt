package com.mondo.monitor

import android.Manifest.permission as P
import android.app.AppOpsManager
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.location.Location
import android.location.LocationManager
import android.os.Looper
import android.os.Process
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import com.mondo.monitor.core.AesVault
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.Features
import com.mondo.monitor.keyboard.MondoKeyboard
import com.mondo.monitor.keyboard.RecordingPolicy
import com.mondo.monitor.monitor.CHANNEL
import com.mondo.monitor.monitor.MonitorService
import com.mondo.monitor.monitor.createChannel
import java.io.File
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

class TestApp : MondoApp() {
    override val engine by lazy { Engine(this, AesVault { SecretKeySpec(ByteArray(32), "AES") }) }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = TestApp::class, sdk = [35], qualifiers = "w400dp-h800dp-xhdpi")
class ServiceTest {
    private val app: TestApp = ApplicationProvider.getApplicationContext()
    private val notes = app.getSystemService(NotificationManager::class.java)
    private val locations = app.getSystemService(LocationManager::class.java)
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Before fun setUp() {
        runCatching { WorkManager.initialize(app, Configuration.Builder().build()) }
        createChannel(app)
        shadowOf(app).grantPermissions(P.POST_NOTIFICATIONS, P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION, P.ACCESS_BACKGROUND_LOCATION)
        shadowOf(locations).setLocationEnabled(true)
        shadowOf(app.getSystemService(AppOpsManager::class.java)).setMode(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), app.packageName, AppOpsManager.MODE_ALLOWED)
        Settings.Secure.putString(app.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD, "${app.packageName}/.keyboard.MondoKeyboard")
    }

    private fun title() = notes.activeNotifications.single().notification.extras.getString("android.title")

    @Test fun `service shows its notification, records location, and follows revoked permission`() {
        app.engine.store.consent = Features(location = true)
        val c = Robolectric.buildService(MonitorService::class.java, Intent()).create().startCommand(0, 1)
        idle()
        assertTrue(c.get().foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION != 0)
        assertEquals("Sharing this phone's location", title())
        for (p in locations.allProviders) shadowOf(locations).simulateLocation(p, Location(p).apply { latitude = 41.0; longitude = 2.0; accuracy = 4f; time = System.currentTimeMillis(); elapsedRealtimeNanos = 1 })
        idle()
        assertEquals(1, app.engine.outbox.size())
        assertEquals(41.0, app.engine.store.lastLocation!!.lat, 0.0)

        shadowOf(app).denyPermissions(P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION)
        app.engine.touch(); idle()
        assertEquals("Monitoring is not working", title())
        c.destroy()
    }

    @Test fun `without all-the-time access a background start does not claim location`() {
        shadowOf(app).denyPermissions(P.ACCESS_BACKGROUND_LOCATION)
        app.engine.store.consent = Features(location = true)
        val c = Robolectric.buildService(MonitorService::class.java, Intent()).create().startCommand(0, 1)
        idle()
        assertEquals("none", app.engine.permissions.read().location)
        assertTrue("Open the app to resume location" in notes.activeNotifications.single().notification.extras.getCharSequence("android.text").toString())
        c.destroy()
    }

    @Test fun `without consent the service ends itself`() {
        val c = Robolectric.buildService(MonitorService::class.java, Intent()).create().startCommand(0, 1)
        assertTrue(shadowOf(c.get()).isStoppedBySelf)
        c.destroy()
    }

    @Test fun `with notifications off nothing counts as permitted`() {
        shadowOf(notes).setNotificationsEnabled(false)
        assertEquals(com.mondo.monitor.core.Permissions(), app.engine.permissions.read())
        shadowOf(notes).setNotificationsEnabled(true)
        assertEquals(CHANNEL, notes.getNotificationChannel(CHANNEL).id)
    }

    private fun texts(v: View): List<TextView> = if (v is ViewGroup) (0 until v.childCount).flatMap { texts(v.getChildAt(it)) } else listOfNotNull(v as? TextView)

    @Test fun `keyboard strip tells the truth in this app and in others`() {
        app.engine.store.consent = Features(text = true)
        val k = Robolectric.buildService(MondoKeyboard::class.java).create().get()
        val view = k.onCreateInputView()
        val info = EditorInfo().apply { inputType = InputType.TYPE_CLASS_TEXT; packageName = app.packageName; privateImeOptions = RecordingPolicy.MARK + "Message" }
        fun strip(i: EditorInfo): String { k.onStartInput(i, false); k.onStartInputView(i, false); return texts(view).first().text.toString() }
        assertTrue("shared with your administrator" in strip(info))
        System.getenv("MONDO_SCREENSHOTS")?.let { dir ->
            view.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY), View.MeasureSpec.UNSPECIFIED)
            view.layout(0, 0, 800, view.measuredHeight)
            val b = Bitmap.createBitmap(800, view.measuredHeight, Bitmap.Config.ARGB_8888); view.draw(Canvas(b))
            File(dir, "a-keyboard.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        assertEquals("Not recording", strip(EditorInfo().apply { inputType = InputType.TYPE_CLASS_TEXT; packageName = "com.whatsapp"; privateImeOptions = info.privateImeOptions }))
        app.engine.store.consent = null
        assertEquals("Not recording", strip(info))
        assertFalse(texts(view).none { it.text == "q" || it.text == "Q" })
    }
}
