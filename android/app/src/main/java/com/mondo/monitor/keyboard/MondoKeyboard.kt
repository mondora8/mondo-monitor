package com.mondo.monitor.keyboard

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.inputmethodservice.InputMethodService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.ExtractedTextRequest
import android.view.inputmethod.InputMethodManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.mondo.monitor.engine

/** A plain keyboard. Its top strip always says whether typing is being recorded. */
class MondoKeyboard : InputMethodService() {
    private enum class Shift { OFF, ONCE, LOCK }

    private var shift = Shift.OFF
    private var symbols = false
    private var root: LinearLayout? = null
    private lateinit var strip: TextView
    private lateinit var keys: LinearLayout

    /** Set only while the current field may be recorded. */
    private var recording: String? = null
    private var draft = ""

    private val dark get() = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private val ink get() = if (dark) 0xFFE8F0EE.toInt() else 0xFF10262B.toInt()
    private val page get() = if (dark) 0xFF0B1A1D.toInt() else 0xFFDDE5E3.toInt()
    private val keyColor get() = if (dark) 0xFF1B3336.toInt() else Color.WHITE
    private val keyAlt get() = if (dark) 0xFF26403F.toInt() else 0xFFC3D0CD.toInt()
    private val brand get() = if (dark) 0xFF4FB8AB.toInt() else 0xFF0B6E69.toInt()
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreateInputView(): View {
        val r = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(page); layoutDirection = View.LAYOUT_DIRECTION_LTR }
        strip = TextView(this).apply { textSize = 13f; gravity = Gravity.CENTER; setPadding(dp(8), dp(7), dp(8), dp(5)) }
        keys = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(3), 0, dp(3), dp(4)) }
        r.addView(strip); r.addView(keys)
        // On Android 15 and later the keyboard draws behind the navigation bar.
        ViewCompat.setOnApplyWindowInsetsListener(r) { v, insets ->
            v.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom)
            insets
        }
        root = r
        return r
    }

    override fun onStartInput(info: EditorInfo?, restarting: Boolean) {
        super.onStartInput(info, restarting)
        if (!restarting) commitDraft()
        val e = applicationContext.engine
        recording = if (e.store.consent?.text == true && e.permissions.read().text) RecordingPolicy.field(packageName, info) else null
    }

    override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        symbols = info.inputType and InputType.TYPE_MASK_CLASS in setOf(InputType.TYPE_CLASS_NUMBER, InputType.TYPE_CLASS_PHONE, InputType.TYPE_CLASS_DATETIME)
        shift = if (currentInputConnection?.getCursorCapsMode(info.inputType) ?: 0 != 0) Shift.ONCE else Shift.OFF
        strip.text = if (recording != null) "● Typing here is shared with your administrator" else "Not recording"
        strip.setTextColor(if (recording != null) brand else ink)
        strip.contentDescription = if (recording != null) "Recording. Typing here is shared with your administrator" else "Not recording"
        draw()
    }

    override fun onUpdateSelection(oldStart: Int, oldEnd: Int, newStart: Int, newEnd: Int, candStart: Int, candEnd: Int) {
        super.onUpdateSelection(oldStart, oldEnd, newStart, newEnd, candStart, candEnd)
        // The app emptied the field, which means the text was sent.
        if (recording != null && draft.isNotBlank() && newStart == 0 && newEnd == 0 && current().isEmpty()) commitDraft()
    }

    override fun onFinishInput() {
        commitDraft()
        recording = null
        super.onFinishInput()
    }

    private fun current() = currentInputConnection?.getExtractedText(ExtractedTextRequest(), 0)?.text?.toString().orEmpty()

    private fun remember() {
        if (recording == null) return
        val now = current()
        if (now.isNotEmpty() || draft.length <= 1) draft = now
    }

    private fun commitDraft() {
        val field = recording ?: return
        val text = RecordingPolicy.clean(draft.trim())
        draft = ""
        if (text.isNotEmpty()) applicationContext.engine.typedText(field, text)
    }

    // ---- keys
    private val letters = listOf("qwertyuiop", "asdfghjkl", "zxcvbnm")
    private val signs = listOf("1234567890", "@#€_&-+()/", "*\"':;!?")

    private fun draw() {
        keys.removeAllViews()
        val rows = if (symbols) signs else letters
        rows.forEachIndexed { i, chars ->
            val row = row()
            if (i == 1 && !symbols) row.addView(View(this), LinearLayout.LayoutParams(0, 1, 0.5f))
            if (i == 2) row.key(if (symbols) "" else if (shift == Shift.LOCK) "⇪" else "⇧", 1.5f, keyAlt, "Shift", enabled = !symbols, active = shift != Shift.OFF) { cycleShift() }
            for (c in chars) {
                val s = if (shift != Shift.OFF && !symbols) c.uppercase() else c.toString()
                row.key(s, 1f, keyColor) { type(s) }
            }
            if (i == 1 && !symbols) row.addView(View(this), LinearLayout.LayoutParams(0, 1, 0.5f))
            if (i == 2) row.key("⌫", 1.5f, keyAlt, "Delete", repeat = true) { delete() }
            keys.addView(row)
        }
        val last = row()
        last.key(if (symbols) "ABC" else "?123", 1.5f, keyAlt, if (symbols) "Letters" else "Numbers and symbols") { symbols = !symbols; draw() }
        last.key("⌨", 1f, keyAlt, "Switch keyboard") { switchKeyboard() }
        last.key(",", 1f, keyColor) { type(",") }
        last.key("space", 4f, keyColor, "Space") { type(" ") }
        last.key(".", 1f, keyColor) { type(".") }
        val (label, say) = enterLabel()
        last.key(label, 1.5f, brand, say, active = true) { enter() }
        keys.addView(last)
    }

    private fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }

    @SuppressLint("ClickableViewAccessibility")
    private fun LinearLayout.key(
        label: String, weight: Float, color: Int, say: String = label, enabled: Boolean = true, active: Boolean = false, repeat: Boolean = false, action: () -> Unit,
    ) {
        val v = TextView(context).apply {
            text = label
            contentDescription = say
            gravity = Gravity.CENTER
            textSize = if (label.length > 1) 15f else 22f
            setTextColor(if (color == brand) (if (dark) 0xFF06201E.toInt() else Color.WHITE) else if (active) brand else ink)
            background = RippleDrawable(ColorStateList.valueOf(0x33000000), GradientDrawable().apply { setColor(color); cornerRadius = dp(6).toFloat() }, null)
            isEnabled = enabled
            visibility = if (enabled) View.VISIBLE else View.INVISIBLE
            setOnClickListener { it.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP); action() }
        }
        if (repeat) {
            val h = Handler(Looper.getMainLooper())
            val again = object : Runnable { override fun run() { action(); h.postDelayed(this, 60) } }
            v.setOnTouchListener { _, e ->
                when (e.action) {
                    MotionEvent.ACTION_DOWN -> h.postDelayed(again, 400)
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> h.removeCallbacks(again)
                }
                false
            }
        }
        addView(v, LinearLayout.LayoutParams(0, dp(50), weight).apply { setMargins(dp(2), dp(3), dp(2), dp(3)) })
    }

    private fun type(s: String) {
        currentInputConnection?.commitText(s, 1)
        remember()
        val auto = currentInputEditorInfo?.let { currentInputConnection?.getCursorCapsMode(it.inputType) } ?: 0
        val next = if (shift == Shift.LOCK) Shift.LOCK else if (auto != 0) Shift.ONCE else Shift.OFF
        if (next != shift) { shift = next; draw() }
    }

    private fun delete() {
        val ic = currentInputConnection ?: return
        if (ic.getSelectedText(0).isNullOrEmpty()) ic.deleteSurroundingTextInCodePoints(1, 0) else ic.commitText("", 1)
        remember()
    }

    private fun cycleShift() {
        shift = when (shift) { Shift.OFF -> Shift.ONCE; Shift.ONCE -> Shift.LOCK; Shift.LOCK -> Shift.OFF }
        draw()
    }

    private fun enterAction(): Int? {
        val o = currentInputEditorInfo?.imeOptions ?: return null
        val a = o and EditorInfo.IME_MASK_ACTION
        return a.takeIf { o and EditorInfo.IME_FLAG_NO_ENTER_ACTION == 0 && a != EditorInfo.IME_ACTION_NONE && a != EditorInfo.IME_ACTION_UNSPECIFIED }
    }

    private fun enterLabel() = when (enterAction()) {
        EditorInfo.IME_ACTION_SEARCH -> "Search" to "Search"
        EditorInfo.IME_ACTION_SEND -> "Send" to "Send"
        EditorInfo.IME_ACTION_NEXT -> "Next" to "Next"
        EditorInfo.IME_ACTION_GO -> "Go" to "Go"
        EditorInfo.IME_ACTION_DONE -> "Done" to "Done"
        else -> "⏎" to "Enter"
    }

    private fun enter() {
        val a = enterAction()
        if (a != null) currentInputConnection?.performEditorAction(a)
        else if ((currentInputEditorInfo?.inputType ?: 0) and InputType.TYPE_TEXT_FLAG_MULTI_LINE != 0) type("\n")
        else sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
    }

    private fun switchKeyboard() {
        val moved = Build.VERSION.SDK_INT >= 28 && switchToNextInputMethod(false)
        if (!moved) getSystemService(InputMethodManager::class.java).showInputMethodPicker()
    }
}
