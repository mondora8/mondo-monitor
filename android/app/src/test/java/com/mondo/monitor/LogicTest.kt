package com.mondo.monitor

import android.text.InputType
import android.view.inputmethod.EditorInfo
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.Features
import com.mondo.monitor.core.Monitoring
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.core.monitoringState
import com.mondo.monitor.keyboard.RecordingPolicy
import com.mondo.monitor.monitor.RawEvent
import com.mondo.monitor.monitor.RawEvent.Type.PAUSED
import com.mondo.monitor.monitor.RawEvent.Type.RESUMED
import com.mondo.monitor.monitor.RawEvent.Type.SCREEN_OFF
import com.mondo.monitor.monitor.RawEvent.Type.SCREEN_ON
import com.mondo.monitor.monitor.Session
import com.mondo.monitor.monitor.buildSessions
import com.mondo.monitor.monitor.notificationText
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class LogicTest {
    private val madrid = ZoneId.of("Europe/Madrid")
    private val all = Features(true, true, true, true)
    private val granted = Permissions(true, true, "full", "precise")

    @Test fun `monitoring is active only when every agreed permission works`() {
        assertEquals(Monitoring.INACTIVE, monitoringState(null, granted))
        assertEquals(Monitoring.BLOCKED, monitoringState(all, Permissions()))
        assertEquals(Monitoring.LIMITED, monitoringState(all, granted.copy(location = "none")))
        assertEquals(Monitoring.LIMITED, monitoringState(all, granted.copy(gallery = "partial")))
        assertEquals(Monitoring.ACTIVE, monitoringState(all, granted))
        assertEquals(Monitoring.ACTIVE, monitoringState(Features(location = true), Permissions(location = "approximate")))
    }

    @Test fun `notification names only what is really shared`() {
        val (title, text) = notificationText(all, granted, locationRunning = true)
        assertEquals("Sharing this phone's location", title)
        assertEquals("Shared with your administrator: location, app activity, gallery, typed text.", text)
        assertFalse("location," in notificationText(all, granted, locationRunning = false).second)
        assertEquals("Monitoring is not working", notificationText(all, Permissions(), false).first)
        assertEquals("Connected. Open the app to resume location.", notificationText(Features(location = true), Permissions(), false, locationPaused = true).second)
    }

    @Test fun `switching activities inside an app is one session`() {
        val r = buildSessions(listOf(
            RawEvent(SCREEN_ON, "", "", 1_000), RawEvent(RESUMED, "a", "One", 2_000), RawEvent(RESUMED, "a", "Two", 5_000), RawEvent(PAUSED, "a", "One", 5_100),
            RawEvent(PAUSED, "a", "Two", 9_000), RawEvent(RESUMED, "b", "X", 9_100), RawEvent(SCREEN_OFF, "", "", 20_000),
        ), 0, 60_000, ZoneId.of("UTC"))
        assertEquals(listOf(Session("app", "a", 2_000, 9_000, "1970-01-01"), Session("app", "b", 9_100, 20_000, "1970-01-01"), Session("screen", "", 1_000, 20_000, "1970-01-01")), r.sessions)
        assertEquals(60_000, r.cursor)
    }

    @Test fun `a running session is reported again from the same start`() {
        val e = listOf(RawEvent(RESUMED, "a", "One", 2_000))
        val first = buildSessions(e, 0, 10_000, madrid)
        assertEquals(2_000, first.cursor)
        val second = buildSessions(e + RawEvent(PAUSED, "a", "One", 30_000), first.cursor, 40_000, madrid)
        assertEquals(first.sessions.single().start, second.sessions.single().start)
        assertEquals(30_000, second.sessions.single().end)
    }

    @Test fun `sessions are cut at local midnight`() {
        val start = ZonedDateTime.of(2026, 12, 28, 23, 50, 0, 0, madrid).toInstant().toEpochMilli()
        val r = buildSessions(listOf(RawEvent(RESUMED, "a", "One", start), RawEvent(PAUSED, "a", "One", start + 1_200_000)), 0, start * 2, madrid)
        assertEquals(listOf("2026-12-28", "2026-12-29"), r.sessions.map { it.day })
        assertEquals(1_200_000, r.sessions.sumOf { it.end - it.start })
    }

    private fun field(pkg: String = "com.mondo.monitor", type: Int = InputType.TYPE_CLASS_TEXT, mark: String? = RecordingPolicy.MARK + "Message", ime: Int = 0) =
        RecordingPolicy.field("com.mondo.monitor", EditorInfo().apply { packageName = pkg; inputType = type; privateImeOptions = mark; imeOptions = ime })

    @Test fun `keyboard records only the marked field of this app`() {
        assertEquals("Message", field())
        assertNull(field(pkg = "com.whatsapp"))
        assertNull(field(mark = null))
        assertNull(field(type = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD))
        assertNull(field(type = InputType.TYPE_CLASS_NUMBER))
        assertNull(field(ime = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING))
        assertNull(RecordingPolicy.field("com.mondo.monitor", null))
    }

    @Test fun `payment details and passwords are removed`() {
        assertEquals("Card [card number removed] thanks", RecordingPolicy.clean("Card 4111-1111-1111-1111 thanks"))
        assertEquals("Call 1234567890123", RecordingPolicy.clean("Call 1234567890123"))
        assertEquals("password: [removed] ok", RecordingPolicy.clean("password: hunter2 ok"))
        assertEquals("[account number removed]", RecordingPolicy.clean("NL91 ABNA 0417 1643 00"))
    }

    @Test fun `server address`() {
        assertEquals("https://m.example.com", Engine.normaliseServer(" m.example.com/ "))
        assertThrows(IllegalArgumentException::class.java) { Engine.normaliseServer("ftp://x") }
        assertThrows(IllegalArgumentException::class.java) { Engine.normaliseServer("https://") }
    }
}
