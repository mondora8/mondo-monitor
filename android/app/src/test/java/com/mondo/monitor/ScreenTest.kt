package com.mondo.monitor

import android.app.Application
import android.graphics.Bitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.LastLocation
import com.mondo.monitor.core.Link
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.ui.Actions
import com.mondo.monitor.ui.App
import com.mondo.monitor.ui.Fix
import com.mondo.monitor.ui.MondoTheme
import com.mondo.monitor.ui.Screen
import com.mondo.monitor.ui.UiState
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w400dp-h1100dp-xhdpi")
class ScreenTest {
    @get:Rule val rule = createComposeRule()
    private val log = mutableListOf<String>()
    private val actions = object : Actions {
        override fun register(server: String, code: String) { log += "register" }
        override fun go(screen: Screen) { log += "go $screen" }
        override fun agree(f: Features, existingMedia: Boolean, wifiOnly: Boolean) { log += "agree $f" }
        override fun stop() { log += "stop" }
        override fun sync() {}
        override fun sendMessage(text: String, done: () -> Unit) {}
        override fun deleteCollected() {}
        override fun unregister() {}
        override fun fix(what: Fix) { log += "fix $what" }
        override fun openMap(lat: Double, lng: Double) {}
    }
    private val home = UiState(registered = true, server = "monitor.example.com", deviceId = "3f9a21bc", model = "Google Pixel 9", android = "16")
    private val on = home.copy(consent = Features(true, true, true, true), permissions = Permissions(true, true, "full", "precise"), link = Link.ONLINE,
        lastLocation = LastLocation(41.3874, 2.1686, System.currentTimeMillis()), lastSync = System.currentTimeMillis())

    private fun show(name: String, s: UiState) {
        rule.setContent { MondoTheme { App(s, actions) } }
        val dir = System.getenv("MONDO_SCREENSHOTS") ?: return
        File(dir, "$name.png").outputStream().use { rule.onRoot().captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun register() {
        show("a-register", home.copy(screen = Screen.REGISTER))
        rule.onNodeWithText("Server address").assertIsDisplayed()
        rule.onNodeWithText("Google Pixel 9").assertIsDisplayed()
    }

    @Test fun off() {
        show("a-off", home)
        rule.onNodeWithText("Monitoring is off").assertIsDisplayed()
        rule.onNodeWithText("ACTIVATE MONITORING").performClick()
        assertEquals(listOf("go CONSENT"), log)
    }

    @Test fun active() {
        show("a-active", on)
        rule.onNodeWithText("Monitoring is on").assertIsDisplayed()
        rule.onNodeWithText("This phone's location is being shared").assertIsDisplayed()
        rule.onNodeWithText("Stop monitoring").performScrollTo().performClick()
    }

    @Test fun denied() {
        show("a-denied", on.copy(permissions = Permissions(), link = Link.OFFLINE, lastLocation = null))
        rule.onNodeWithText("Monitoring is not working").assertIsDisplayed()
        rule.onNodeWithText("Monitoring is on").assertDoesNotExist()
        rule.onNodeWithText("Set up").performScrollTo().performClick()
        assertEquals(listOf("fix KEYBOARD"), log)
    }

    @Test @Config(qualifiers = "+night") fun partlyDark() {
        show("a-partly", on.copy(permissions = Permissions(true, false, "partial", "precise"), backgroundLocation = false))
        rule.onNodeWithText("Monitoring is partly working").assertIsDisplayed()
    }

    @Test fun consentStartsWithNothingChosen() {
        show("a-consent", home.copy(screen = Screen.CONSENT))
        rule.onNodeWithText("I agree, start monitoring").assertIsNotEnabled()
        rule.onNodeWithText("Location").performClick()
        rule.onNodeWithText("I agree, start monitoring").performScrollTo().assertIsEnabled().performClick()
        assertEquals(listOf("agree ${Features(location = true)}"), log)
    }

    @Test fun message() = show("a-message", on.copy(screen = Screen.MESSAGE))
}
