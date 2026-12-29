package com.mondo.monitor.ui

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mondo.monitor.core.ApiException
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.LastLocation
import com.mondo.monitor.core.Link
import com.mondo.monitor.core.Monitoring
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.core.Summary
import com.mondo.monitor.core.monitoringState
import com.mondo.monitor.engine
import com.mondo.monitor.monitor.Schedule
import java.io.IOException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class Screen { REGISTER, HOME, CONSENT, MESSAGE, DATA }

data class UiState(
    val screen: Screen = Screen.HOME,
    val registered: Boolean = false,
    val server: String = "",
    val deviceId: String = "",
    val model: String = "",
    val android: String = "",
    val link: Link = Link.OFFLINE,
    val consent: Features? = null,
    val permissions: Permissions = Permissions(),
    val notifications: Boolean = true,
    val locationOn: Boolean = true,
    val backgroundLocation: Boolean = true,
    val lastLocation: LastLocation? = null,
    val lastSync: Long = 0,
    val intervalSec: Int = 300,
    val waiting: Int = 0,
    val wifiOnly: Boolean = true,
    val existingMedia: Boolean = false,
    val withdrawalPending: Boolean = false,
    val summary: Summary? = null,
    val busy: Boolean = false,
    val message: String? = null,
) {
    val monitoring get() = monitoringState(consent, permissions)
}

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val engine = app.engine
    val state = MutableStateFlow(UiState())
    private var loading: Job? = null

    init {
        viewModelScope.launch { combine(engine.changes, engine.link) { _, _ -> }.collect { refresh() } }
    }

    fun refresh() = state.update { s ->
        val st = engine.store
        s.copy(
            screen = if (!engine.registered) Screen.REGISTER else if (s.screen == Screen.REGISTER) Screen.HOME else s.screen,
            registered = engine.registered, server = st.server.orEmpty().substringAfter("://"), deviceId = st.deviceId.orEmpty(),
            model = "${Build.MANUFACTURER.replaceFirstChar(Char::uppercase)} ${Build.MODEL}", android = Build.VERSION.RELEASE,
            link = engine.link.value, consent = st.consent, permissions = engine.permissions.read(), notifications = engine.permissions.notifications(),
            locationOn = engine.permissions.locationSwitchedOn(), backgroundLocation = engine.permissions.backgroundLocation(),
            lastLocation = st.lastLocation, lastSync = st.lastSync, intervalSec = st.config.locationIntervalSec, waiting = engine.outbox.size(),
            wifiOnly = st.wifiOnly, existingMedia = st.existingMedia, withdrawalPending = st.withdrawalPending,
        )
    }

    /** The app came to the front. Restarting the service here also lets location resume after a reboot. */
    fun onVisible() {
        engine.event("app_opened")
        if (engine.store.consent != null) Schedule.startService(getApplication())
        refresh()
    }
    fun onHidden() = engine.event("app_closed")

    fun go(screen: Screen) {
        state.update { it.copy(screen = screen, message = null) }
        engine.event("screen_viewed", when (screen) { Screen.CONSENT -> "Sharing choices"; Screen.MESSAGE -> "Message"; Screen.DATA -> "Your data"; else -> "Home" })
        if (screen == Screen.DATA) loadSummary()
    }
    fun say(text: String?) = state.update { it.copy(message = text) }

    private fun work(block: suspend () -> Unit) {
        if (loading?.isActive == true) return
        loading = viewModelScope.launch {
            state.update { it.copy(busy = true, message = null) }
            try {
                block()
            } catch (_: IOException) {
                say("Cannot reach the server. Check the connection and try again.")
            } catch (e: ApiException) {
                say(e.message)
            } catch (e: IllegalArgumentException) {
                say(e.message)
            }
            state.update { it.copy(busy = false) }
            refresh()
        }
    }

    fun register(server: String, code: String) = work { engine.enroll(server, code); go(Screen.HOME) }

    fun activate(f: Features, existingMedia: Boolean, wifiOnly: Boolean) = work {
        if (!engine.permissions.notifications()) {
            say("Monitoring did not start. It needs notifications, because a notification must show for as long as this phone is monitored.")
            return@work
        }
        engine.store.wifiOnly = wifiOnly
        engine.activate(f, existingMedia)
        go(Screen.HOME)
    }

    fun stop() = work { engine.deactivate(); go(Screen.HOME) }
    fun syncNow() = work { engine.sync(); Schedule.media(getApplication()) }
    fun sendMessage(text: String, done: () -> Unit) = work {
        engine.event("check_in_sent", text.trim())
        done()
        engine.sync(collect = false)
        say("Message sent.")
    }

    fun loadSummary() = work { val s = engine.summary(); state.update { it.copy(summary = s) } }
    fun deleteCollected() = work { engine.deleteCollected(); val s = engine.summary(); state.update { it.copy(summary = s) }; say("Everything collected so far has been deleted.") }
    fun unregister() = work { engine.unregister() }
}
