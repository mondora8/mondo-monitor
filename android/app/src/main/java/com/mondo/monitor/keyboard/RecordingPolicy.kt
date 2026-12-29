package com.mondo.monitor.keyboard

import android.text.InputType
import android.view.inputmethod.EditorInfo

/**
 * Decides whether the keyboard may record. The answer is no unless the text field belongs to this app
 * AND asked to be recorded. Other apps, and any other field in this app, never qualify.
 */
object RecordingPolicy {
    const val MARK = "com.mondo.monitor.record="

    /** The field's name, or null when nothing may be recorded. */
    fun field(ownPackage: String, info: EditorInfo?): String? {
        if (info == null || info.packageName != ownPackage) return null
        val name = info.privateImeOptions?.takeIf { it.startsWith(MARK) }?.removePrefix(MARK) ?: return null
        if (info.inputType and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) return null
        val sensitive = setOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)
        if (info.inputType and InputType.TYPE_MASK_VARIATION in sensitive) return null
        if (info.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0) return null
        return name
    }

    private val digits = Regex("""(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)""")
    private val iban = Regex("""\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b""")
    private val secret = Regex("""\b(cvv|cvc|pin|otp|passcode|password)\b(\s*(?:is|=|:)?\s*)\S+""", RegexOption.IGNORE_CASE)

    /** Removes card numbers, bank accounts and stated passwords before anything is stored on the phone. */
    fun clean(text: String): String = text
        .replace(digits) { if (luhn(it.value.filter(Char::isDigit))) "[card number removed]" else it.value }
        .replace(iban, "[account number removed]")
        .replace(secret) { it.groupValues[1] + it.groupValues[2] + "[removed]" }

    private fun luhn(d: String) = d.reversed().mapIndexed { i, c ->
        val n = c.digitToInt()
        if (i % 2 == 0) n else (n * 2).let { if (it > 9) it - 9 else it }
    }.sum() % 10 == 0
}
