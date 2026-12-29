package com.mondo.monitor.core

import kotlinx.serialization.Serializable

@Serializable
data class Features(
    val activity: Boolean = false,
    val text: Boolean = false,
    val gallery: Boolean = false,
    val location: Boolean = false,
) {
    val any get() = activity || text || gallery || location
}

/** What Android really allows right now, as opposed to what the person agreed to. */
@Serializable
data class Permissions(
    val activity: Boolean = false,
    val text: Boolean = false,
    val gallery: String = NONE,
    val location: String = NONE,
) {
    companion object {
        const val NONE = "none"
        const val FULL = "full"
        const val PARTIAL = "partial"
        const val PRECISE = "precise"
        const val APPROXIMATE = "approximate"
    }
}

enum class Monitoring { INACTIVE, ACTIVE, LIMITED, BLOCKED }

/** Mirrors monitoringState() on the server: consent alone never counts as "active". */
fun monitoringState(consent: Features?, p: Permissions): Monitoring {
    if (consent == null || !consent.any) return Monitoring.INACTIVE
    val working = buildList {
        if (consent.activity) add(p.activity)
        if (consent.text) add(p.text)
        if (consent.gallery) add(p.gallery != Permissions.NONE)
        if (consent.location) add(p.location != Permissions.NONE)
    }
    return when {
        working.none { it } -> Monitoring.BLOCKED
        !working.all { it } || (consent.gallery && p.gallery == Permissions.PARTIAL) -> Monitoring.LIMITED
        else -> Monitoring.ACTIVE
    }
}

@Serializable
data class DeviceConfig(
    val locationIntervalSec: Int = 300, val syncOriginalMedia: Boolean = true,
    /** Above 0: the server's host has no WebSockets, so the phone checks in this often while in use. */
    val checkInSec: Int = 0,
    /** The same with the screen off. */
    val idleCheckInSec: Int = 1200,
)

@Serializable
data class Summary(val activity: Int = 0, val text: Int = 0, val gallery: Int = 0, val location: Int = 0)

@Serializable
data class LastLocation(val lat: Double, val lng: Double, val at: Long)

object Notice {
    const val VERSION = "2026-12-1"
    const val INTRO = "Mondo Monitor sends the information you choose below to the administrator of the server this phone is registered with. " +
        "They can see it on their dashboard, together with this phone's model, Android version, battery level and whether it is online. " +
        "A notification stays visible the whole time. You can stop at any moment in this app, and delete what was collected."
    const val ACTIVITY = "Which apps are installed, which ones you open, when and for how long, how long the screen is on, and what you do inside Mondo Monitor. Not what you do inside other apps."
    const val TEXT = "Text you type with the Mondo keyboard in the message box of this app, including drafts you do not send. Typing in other apps is never recorded. Card numbers and passwords are left out."
    const val GALLERY = "Copies of the photos and videos you allow, with file name and date. You decide in Android whether that is everything or only items you pick."
    const val LOCATION = "Where this phone is, at the interval the administrator sets, including while the app is closed. A history of places is kept."

    /** Exactly what was on screen. Stored with the consent record. */
    fun text(f: Features, existingMedia: Boolean) = buildString {
        appendLine(INTRO)
        if (f.activity) appendLine("\nApp activity: $ACTIVITY")
        if (f.text) appendLine("\nTyped text: $TEXT")
        if (f.gallery) appendLine("\nGallery: $GALLERY " + if (existingMedia) "Existing items are included." else "Only items added from now on.")
        if (f.location) appendLine("\nLocation: $LOCATION")
    }.trim()
}
