package com.mondo.monitor.ui

import android.Manifest.permission as P
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import com.mondo.monitor.core.Features
import com.mondo.monitor.monitor.Schedule
import com.mondo.monitor.monitor.createChannel

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()
    private var afterRequest: (() -> Unit)? = null
    private val ask = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        afterRequest?.invoke()
        afterRequest = null
        vm.onVisiblePermissionsChanged()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        createChannel(this)
        setContent {
            val state by vm.state.collectAsStateWithLifecycle()
            MondoTheme { App(state, actions) }
        }
    }

    override fun onStart() { super.onStart(); visible = true; vm.onVisible() }
    override fun onResume() { super.onResume(); vm.refresh() }
    override fun onStop() { visible = false; vm.onHidden(); super.onStop() }

    /** Coming back from Android's keyboard list, or its picker closing, changes no lifecycle state. */
    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus) vm.refresh() }

    private fun MainViewModel.onVisiblePermissionsChanged() {
        if (state.value.consent != null) Schedule.startService(this@MainActivity)
        refresh()
    }

    private fun request(list: List<String>, then: (() -> Unit)? = null) {
        afterRequest = then
        ask.launch(list.toTypedArray())
    }

    private fun open(vararg intents: Intent) {
        for (i in intents) if (runCatching { startActivity(i) }.isSuccess) return
        vm.say("Open Android's settings to change this.")
    }
    private val appSettings get() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))

    private val mediaPermissions = when {
        Build.VERSION.SDK_INT >= 34 -> listOf(P.READ_MEDIA_IMAGES, P.READ_MEDIA_VIDEO, P.READ_MEDIA_VISUAL_USER_SELECTED)
        Build.VERSION.SDK_INT >= 33 -> listOf(P.READ_MEDIA_IMAGES, P.READ_MEDIA_VIDEO)
        else -> listOf(P.READ_EXTERNAL_STORAGE)
    }
    private val locationPermissions = listOf(P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION)

    private val actions = object : Actions {
        override fun register(server: String, code: String) { vm.register(server, code) }
        override fun go(screen: Screen) = vm.go(screen)
        override fun agree(f: Features, existingMedia: Boolean, wifiOnly: Boolean) {
            val need = buildList {
                if (Build.VERSION.SDK_INT >= 33) add(P.POST_NOTIFICATIONS)
                if (f.location) addAll(locationPermissions)
                if (f.gallery) addAll(mediaPermissions)
            }
            // Whatever the person answers, activation reports the permissions Android really granted.
            if (need.isEmpty()) vm.activate(f, existingMedia, wifiOnly) else request(need) { vm.activate(f, existingMedia, wifiOnly) }
        }
        override fun stop() { vm.stop() }
        override fun sync() { vm.syncNow() }
        override fun sendMessage(text: String, done: () -> Unit) { vm.sendMessage(text, done) }
        override fun deleteCollected() { vm.deleteCollected() }
        override fun unregister() { vm.unregister() }

        override fun fix(what: Fix) = when (what) {
            Fix.NOTIFICATIONS -> open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName), appSettings)
            Fix.USAGE -> open(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, Uri.fromParts("package", packageName, null)), Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
            Fix.KEYBOARD -> {
                val ime = getSystemService(InputMethodManager::class.java)
                if (ime.enabledInputMethodList.any { it.packageName == packageName }) ime.showInputMethodPicker()
                else open(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS))
            }
            Fix.GALLERY -> askOrSettings(mediaPermissions)
            Fix.LOCATION -> askOrSettings(locationPermissions)
            Fix.LOCATION_SWITCH -> open(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            Fix.BACKGROUND_LOCATION -> request(listOf(P.ACCESS_BACKGROUND_LOCATION))
            Fix.APP_SETTINGS -> open(appSettings)
        }
        override fun openMap(lat: Double, lng: Double) = open(
            Intent(Intent.ACTION_VIEW, Uri.parse("geo:$lat,$lng?q=$lat,$lng")),
            Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/search/?api=1&query=$lat,$lng")),
        )
    }

    /** After two refusals Android stops showing its question and answers at once; then settings are the only way. */
    private fun askOrSettings(list: List<String>) {
        val asked = System.currentTimeMillis()
        val before = vm.state.value.permissions
        request(list) {
            vm.refresh()
            if (System.currentTimeMillis() - asked < 400 && vm.state.value.permissions == before) open(appSettings)
        }
    }

    companion object {
        /** Android only lets location sharing begin while the app is on screen. */
        @Volatile var visible = false
            private set
    }
}
