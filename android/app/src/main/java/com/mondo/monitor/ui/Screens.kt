package com.mondo.monitor.ui

import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PlatformImeOptions
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.mondo.monitor.R
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.Link
import com.mondo.monitor.core.Monitoring
import com.mondo.monitor.core.Notice
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.keyboard.RecordingPolicy
import java.util.Locale

enum class Fix { NOTIFICATIONS, USAGE, KEYBOARD, GALLERY, LOCATION, LOCATION_SWITCH, BACKGROUND_LOCATION, APP_SETTINGS }

interface Actions {
    fun register(server: String, code: String)
    fun go(screen: Screen)
    fun agree(f: Features, existingMedia: Boolean, wifiOnly: Boolean)
    fun stop()
    fun sync()
    fun sendMessage(text: String, done: () -> Unit)
    fun deleteCollected()
    fun unregister()
    fun fix(what: Fix)
    fun openMap(lat: Double, lng: Double)
}

private val type @Composable get() = MaterialTheme.typography
private val colors @Composable get() = MaterialTheme.colorScheme

@Composable
fun App(s: UiState, a: Actions) = Surface(Modifier.fillMaxSize(), color = colors.background) {
    if (s.screen != Screen.HOME && s.screen != Screen.REGISTER) BackHandler { a.go(Screen.HOME) }
    when (s.screen) {
        Screen.REGISTER -> Register(s, a)
        Screen.HOME -> Home(s, a)
        Screen.CONSENT -> Consent(s, a)
        Screen.MESSAGE -> Message(s, a)
        Screen.DATA -> Data(s, a)
    }
}

@Composable
private fun Page(s: UiState, title: String?, onBack: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) =
    Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding(), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 600.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp), Arrangement.spacedBy(16.dp)) {
            if (onBack != null) TextButton(onBack) { Text("Back") }
            if (title != null) Text(title, Modifier.semantics { heading() }, style = type.headlineSmall)
            s.message?.let {
                Text(it, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(colors.primaryContainer).padding(14.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    color = colors.onPrimaryContainer, style = type.bodyLarge)
            }
            content()
        }
    }

@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) = Surface(
    Modifier.fillMaxWidth(), RoundedCornerShape(14.dp), border = BorderStroke(1.dp, colors.outlineVariant),
) { Column(Modifier.padding(16.dp), content = content) }

@Composable
private fun Brand() = Row(verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.size(52.dp).clip(RoundedCornerShape(13.dp)).background(Color(0xFF0E2A2F)), Alignment.Center) {
        // The launcher mark has wide safe margins, so it is drawn larger than its box.
        Image(painterResource(R.drawable.ic_status), null, Modifier.size(38.dp))
    }
    Spacer(Modifier.width(14.dp))
    Text("Mondo Monitor", Modifier.semantics { heading() }, style = type.headlineSmall)
}

@Composable
private fun Dot(color: Color, filled: Boolean = true) =
    Box(Modifier.size(11.dp).clip(CircleShape).then(if (filled) Modifier.background(color) else Modifier.border(2.dp, color, CircleShape)))

@Composable
private fun Fact(label: String, value: String) = Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), Arrangement.SpaceBetween) {
    Text(label, color = colors.onSurfaceVariant, style = type.bodyLarge)
    Spacer(Modifier.width(16.dp))
    Text(value, style = type.bodyLarge, textAlign = TextAlign.End)
}

@Composable
private fun BigButton(text: String, enabled: Boolean, onClick: () -> Unit) = Button(
    onClick, Modifier.fillMaxWidth().heightIn(min = 64.dp), enabled, RoundedCornerShape(14.dp),
) { Text(text, style = type.titleLarge, textAlign = TextAlign.Center) }

@Composable
private fun Secondary(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable () -> Unit) = OutlinedButton(
    onClick, modifier, enabled, colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.primary), border = BorderStroke(1.dp, colors.outline),
) { content() }

private fun ago(ms: Long) = if (ms == 0L) "Not yet" else if (System.currentTimeMillis() - ms < 60_000) "Just now" else DateUtils.getRelativeTimeSpanString(ms).toString()

// ---- registration

@Composable
private fun Register(s: UiState, a: Actions) = Page(s, null) {
    var server by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    Brand()
    Text("Register this phone", style = type.titleLarge)
    Text("Your administrator gives you a server address and a one-time code. Registering shares only this phone's model and Android version. Nothing else is collected until you agree to it.",
        style = type.bodyLarge, color = colors.onSurfaceVariant)
    Card {
        Fact("This phone", s.model)
        Fact("Android version", s.android)
        Fact("Connection", "Not registered")
    }
    OutlinedTextField(server, { server = it }, Modifier.fillMaxWidth(), label = { Text("Server address") }, singleLine = true,
        placeholder = { Text("monitor.example.com") }, keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri))
    OutlinedTextField(code, { code = it.uppercase() }, Modifier.fillMaxWidth(), label = { Text("Registration code") }, singleLine = true,
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false))
    BigButton(if (s.busy) "Registering…" else "Register this phone", !s.busy && server.isNotBlank() && code.isNotBlank()) { a.register(server, code) }
}

// ---- home

@Composable
private fun Home(s: UiState, a: Actions) = Page(s, null) {
    var stopping by rememberSaveable { mutableStateOf(false) }
    Brand()
    val (color, title, text) = when (s.monitoring) {
        Monitoring.INACTIVE -> Triple(colors.outline, "Monitoring is off", if (s.withdrawalPending) "Nothing is collected. The server will be told as soon as there is a connection." else "Nothing is collected or shared.")
        Monitoring.ACTIVE -> Triple(colors.good, "Monitoring is on", "Everything you agreed to is being shared with your administrator.")
        Monitoring.LIMITED -> Triple(colors.warn, "Monitoring is partly working", "Some of what you agreed to needs a permission. See below.")
        Monitoring.BLOCKED -> Triple(colors.error, "Monitoring is not working", if (!s.notifications) "Notifications are off, so nothing is collected." else "Android has not given permission for anything you agreed to.")
    }
    Surface(Modifier.fillMaxWidth(), RoundedCornerShape(14.dp), border = BorderStroke(2.dp, color)) {
        Column(Modifier.padding(16.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
            Row(verticalAlignment = Alignment.CenterVertically) { Dot(color, s.monitoring != Monitoring.INACTIVE); Spacer(Modifier.width(10.dp)); Text(title, style = type.titleLarge) }
            Text(text, Modifier.padding(top = 4.dp), style = type.bodyLarge, color = colors.onSurfaceVariant)
            if (s.consent?.location == true && s.permissions.location != Permissions.NONE)
                Text("This phone's location is being shared", Modifier.padding(top = 8.dp), style = type.titleSmall, color = color)
        }
    }
    if (s.consent == null) BigButton("ACTIVATE MONITORING", !s.busy) { a.go(Screen.CONSENT) }
    else {
        Sharing(s, a)
        if (s.consent.location) LocationCard(s, a)
    }
    Card {
        Text("This phone", style = type.titleMedium)
        Fact("Model", s.model)
        Fact("Android version", s.android)
        Fact("Device ID", s.deviceId.take(8).uppercase())
        Fact("Server", s.server)
        Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            Text("Connection", color = colors.onSurfaceVariant, style = type.bodyLarge)
            Row(verticalAlignment = Alignment.CenterVertically) {
                val on = s.link == Link.ONLINE
                Dot(if (on) colors.good else colors.outline, on); Spacer(Modifier.width(8.dp))
                Text(when { on -> "Connected"; s.link == Link.CONNECTING -> "Connecting"; s.consent == null -> "Registered, idle"; else -> "No connection" }, style = type.bodyLarge)
            }
        }
        if (s.consent != null) {
            Fact("Last sync", ago(s.lastSync))
            if (s.waiting > 0) Fact("Waiting to be sent", "${s.waiting}")
        }
    }
    if (s.consent != null) {
        Secondary({ a.sync() }, Modifier.fillMaxWidth().heightIn(min = 48.dp), !s.busy) { Text(if (s.busy) "Syncing…" else "Sync now") }
        Secondary({ a.go(Screen.MESSAGE) }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Write to your administrator") }
    }
    Secondary({ a.go(Screen.DATA) }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Your collected data") }
    if (s.consent != null) Button({ stopping = true }, Modifier.fillMaxWidth().heightIn(min = 52.dp), !s.busy, colors = ButtonDefaults.buttonColors(colors.error, colors.onError)) { Text("Stop monitoring", style = type.titleMedium) }
    if (stopping) Ask("Stop monitoring?", "Collection ends immediately and your administrator is told. What was already collected stays until you delete it under “Your collected data”.", "Stop monitoring", { stopping = false }) { a.stop() }
}

@Composable
private fun Sharing(s: UiState, a: Actions) = Card {
    val f = s.consent!!
    val p = s.permissions
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        Text("What you share", style = type.titleMedium)
        TextButton({ a.go(Screen.CONSENT) }) { Text("Change") }
    }
    if (!s.notifications) {
        Line("Notifications", "Off, so nothing is collected", false, "Turn on") { a.fix(Fix.NOTIFICATIONS) }
        return@Card
    }
    if (f.activity) Line("App activity", if (p.activity) "Shared" else "Needs usage access", p.activity, "Allow".takeIf { !p.activity }) { a.fix(Fix.USAGE) }
    if (f.location) {
        val ok = p.location != Permissions.NONE
        val state = when { !s.locationOn -> "Location is off on this phone"; !ok -> "Needs location permission"; !s.backgroundLocation -> "Shared, but pauses after a restart until you open the app"; p.location == Permissions.APPROXIMATE -> "Shared, approximate only"; else -> "Shared" }
        val fix = when { !s.locationOn -> Fix.LOCATION_SWITCH; !ok -> Fix.LOCATION; !s.backgroundLocation -> Fix.BACKGROUND_LOCATION; else -> null }
        Line("Location", state, ok, when (fix) { null -> null; Fix.BACKGROUND_LOCATION -> "Always allow"; Fix.LOCATION_SWITCH -> "Turn on"; else -> "Allow" }) { fix?.let(a::fix) }
    }
    if (f.gallery) {
        val none = p.gallery == Permissions.NONE
        Line("Gallery", when (p.gallery) { Permissions.FULL -> "Shared"; Permissions.PARTIAL -> "Only items you selected"; else -> "Needs photo permission" }, !none,
            when (p.gallery) { Permissions.FULL -> null; Permissions.PARTIAL -> "Select more"; else -> "Allow" }) { a.fix(Fix.GALLERY) }
    }
    if (f.text) Line("Typed text", if (p.text) "Shared, in this app only" else "Needs the Mondo keyboard", p.text, "Set up".takeIf { !p.text }) { a.fix(Fix.KEYBOARD) }
    TextButton({ a.fix(Fix.APP_SETTINGS) }) { Text("Take back permissions in Android settings") }
}

@Composable
private fun Line(name: String, state: String, ok: Boolean, action: String?, onAction: () -> Unit) {
    HorizontalDivider(color = colors.outlineVariant)
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(name, style = type.titleSmall.copy(fontSize = type.bodyLarge.fontSize))
            Text(state, style = type.bodyMedium, color = if (ok) colors.good else colors.error)
        }
        if (action != null) { Spacer(Modifier.width(8.dp)); Secondary(onAction) { Text(action) } }
    }
}

@Composable
private fun LocationCard(s: UiState, a: Actions) = Card {
    Text("Your last shared location", style = type.titleMedium)
    val l = s.lastLocation
    if (l == null) Text(if (s.permissions.location == Permissions.NONE) "Not available." else "Waiting for the first position. This can take a while indoors.", style = type.bodyLarge, color = colors.onSurfaceVariant)
    else {
        Text(String.format(Locale.US, "%.6f, %.6f", l.lat, l.lng), Modifier.padding(top = 4.dp), style = type.titleLarge)
        Text("${ago(l.at)}, updated every ${if (s.intervalSec < 3600) "${s.intervalSec / 60} min" else "${s.intervalSec / 3600} h"}", style = type.bodyLarge, color = colors.onSurfaceVariant)
        TextButton({ a.openMap(l.lat, l.lng) }) { Text("Show on map") }
    }
}

@Composable
private fun Ask(title: String, text: String, action: String, onClose: () -> Unit, onYes: () -> Unit) = AlertDialog(
    onClose, { TextButton({ onClose(); onYes() }) { Text(action, color = colors.error) } }, dismissButton = { TextButton(onClose) { Text("Cancel") } },
    title = { Text(title, style = type.titleLarge) }, text = { Text(text, style = type.bodyLarge) },
)

// ---- consent

@Composable
private fun Consent(s: UiState, a: Actions) = Page(s, if (s.consent == null) "Choose what to share" else "Change what you share", { a.go(Screen.HOME) }) {
    val had = s.consent ?: Features()
    var activity by rememberSaveable { mutableStateOf(had.activity) }
    var location by rememberSaveable { mutableStateOf(had.location) }
    var gallery by rememberSaveable { mutableStateOf(had.gallery) }
    var text by rememberSaveable { mutableStateOf(had.text) }
    var existing by rememberSaveable { mutableStateOf(s.existingMedia) }
    var wifi by rememberSaveable { mutableStateOf(s.wifiOnly) }
    val f = Features(activity, text, gallery, location)
    Text(Notice.INTRO, style = type.bodyLarge)
    Choice("App activity", Notice.ACTIVITY, activity, { activity = it }) {}
    Choice("Location", Notice.LOCATION, location, { location = it }) {}
    Choice("Gallery", Notice.GALLERY, gallery, { gallery = it }) {
        if (gallery) {
            Toggle("Include photos and videos already on this phone", existing) { existing = it }
            Toggle("Upload on Wi-Fi only", wifi) { wifi = it }
        }
    }
    Choice("Typed text", Notice.TEXT, text, { text = it }) {}
    Text("Android will now ask for the permissions these need. You can say no to any of them; that item is then not shared.", style = type.bodyLarge, color = colors.onSurfaceVariant)
    BigButton(when { s.busy -> "One moment…"; s.consent == null -> "I agree, start monitoring"; else -> "I agree to these changes" }, f.any && !s.busy) { a.agree(f, existing, wifi) }
    if (!f.any) Text("Choose at least one item, or go back.", Modifier.fillMaxWidth(), textAlign = TextAlign.Center, color = colors.onSurfaceVariant)
}

@Composable
private fun Choice(name: String, what: String, on: Boolean, onChange: (Boolean) -> Unit, more: @Composable ColumnScope.() -> Unit) = Card {
    Toggle(name, on, onChange, big = true)
    Text(what, style = type.bodyLarge, color = colors.onSurfaceVariant)
    more()
}

@Composable
private fun Toggle(name: String, on: Boolean, onChange: (Boolean) -> Unit) = Toggle(name, on, onChange, false)

@Composable
private fun Toggle(name: String, on: Boolean, onChange: (Boolean) -> Unit, big: Boolean) =
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).toggleable(on, role = Role.Switch, onValueChange = onChange), verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f), style = if (big) type.titleMedium else type.bodyLarge)
        Spacer(Modifier.width(12.dp))
        Switch(on, null)
    }

// ---- message

@Composable
private fun Message(s: UiState, a: Actions) = Page(s, "Write to your administrator", { a.go(Screen.HOME) }) {
    var text by rememberSaveable { mutableStateOf("") }
    val recorded = s.consent?.text == true && s.permissions.text
    Text(if (recorded) "You agreed to share typed text, so what you type here with the Mondo keyboard is recorded even if you do not press Send." else "Only what you send is shared.",
        style = type.bodyLarge, color = colors.onSurfaceVariant)
    OutlinedTextField(text, { if (it.length <= 500) text = it }, Modifier.fillMaxWidth().heightIn(min = 140.dp), label = { Text("Message") },
        // Marks this as the one field the Mondo keyboard may record.
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences, platformImeOptions = PlatformImeOptions(RecordingPolicy.MARK + "Message")))
    if (s.consent?.activity == true) BigButton("Send message", text.isNotBlank() && !s.busy) { a.sendMessage(text) { text = "" } }
    else Text("Sending messages needs “App activity” to be shared, because they appear in the activity timeline.", style = type.bodyLarge)
}

// ---- data

@Composable
private fun Data(s: UiState, a: Actions) = Page(s, "Your collected data", { a.go(Screen.HOME) }) {
    var ask by rememberSaveable { mutableStateOf("") }
    Text("This is what the server holds about this phone.", style = type.bodyLarge, color = colors.onSurfaceVariant)
    Card {
        val d = s.summary
        Fact("App sessions", d?.activity?.toString() ?: "–")
        Fact("Locations", d?.location?.toString() ?: "–")
        Fact("Photos and videos", d?.gallery?.toString() ?: "–")
        Fact("Typed texts", d?.text?.toString() ?: "–")
    }
    Secondary({ ask = "delete" }, Modifier.fillMaxWidth().heightIn(min = 48.dp), !s.busy) { Text("Delete everything collected", color = colors.error) }
    Secondary({ ask = "unregister" }, Modifier.fillMaxWidth().heightIn(min = 48.dp), !s.busy) { Text("Unregister this phone", color = colors.error) }
    Spacer(Modifier.height(8.dp))
    Text("The record of when you agreed and when you stopped is kept as proof, also after deletion.", style = type.bodyMedium, color = colors.onSurfaceVariant)
    if (ask == "delete") Ask("Delete everything collected?", "All data about this phone is removed from the server, including uploaded photos and videos. This cannot be undone." + if (s.consent != null) " Monitoring stays on, and new data will be collected." else "", "Delete", { ask = "" }) { a.deleteCollected() }
    if (ask == "unregister") Ask("Unregister this phone?", "Monitoring stops, all collected data is deleted from the server, and the phone needs a new code to register again.", "Unregister", { ask = "" }) { a.unregister() }
}
