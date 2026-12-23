package com.careersync.dialer

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.telecom.Call
import android.telecom.TelecomManager
import android.telecom.VideoProfile
import android.telephony.PhoneNumberUtils
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

class PhoneActivity : Activity() {
    private lateinit var root: LinearLayout
    private lateinit var number: EditText
    private var wasInCall = false
    private var muted = false
    private var speaker = false
    private var scriptCall: Call? = null
    private var chosenJob = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val scroll = ScrollView(this).apply { addView(root) }
        scroll.setOnApplyWindowInsetsListener { view, insets ->
            @Suppress("DEPRECATION")
            view.setPadding(dp(20), insets.systemWindowInsetTop + dp(16), dp(20), insets.systemWindowInsetBottom + dp(16))
            insets
        }
        setContentView(scroll)
        number = EditText(this).apply {
            hint = "Phone number"
            inputType = InputType.TYPE_CLASS_PHONE
        }
        showIncomingNumber(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        showIncomingNumber(intent)
        render()
    }

    override fun onResume() {
        super.onResume()
        CareerSyncInCallService.onUiChange = ::render
        render()
    }

    override fun onPause() {
        CareerSyncInCallService.onUiChange = null
        super.onPause()
    }

    private fun showIncomingNumber(intent: Intent) {
        if (intent.action == Intent.ACTION_DIAL && intent.data?.scheme == "tel")
            number.setText(intent.data?.schemeSpecificPart.orEmpty())
    }

    @Suppress("DEPRECATION")
    private fun render() {
        val service = CareerSyncInCallService.current
        val call = CareerSyncInCallService.callsForUi.firstOrNull { it.state == Call.STATE_RINGING }
            ?: CareerSyncInCallService.callsForUi.firstOrNull { it.state != Call.STATE_DISCONNECTED }
        root.removeAllViews()
        root.addView(TextView(this).apply {
            text = "CareerSync Dialer"
            textSize = 26f
        })
        if (call == null) {
            if (wasInCall) { finish(); return }
            (number.parent as? LinearLayout)?.removeView(number)
            root.addView(number, LinearLayout.LayoutParams(-1, -2))
            keypad { digit -> number.append(digit.toString()) }
            addButton("Delete digit") {
                val length = number.text.length
                if (length > 0) number.text.delete(length - 1, length)
            }
            addButton("Call") {
                val value = PhoneNumberUtils.stripSeparators(number.text.toString())
                if (value.isBlank()) return@addButton
                if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(Manifest.permission.CALL_PHONE), 200)
                } else {
                    getSystemService(TelecomManager::class.java).placeCall(Uri.fromParts("tel", value, null), Bundle())
                }
            }
            return
        }
        wasInCall = true
        root.addView(TextView(this).apply {
            text = call.details.handle?.schemeSpecificPart ?: "Unknown number"
            textSize = 24f
        })
        CareerSyncInCallService.callerInfo[call]?.let { candidate ->
            val callback = candidate.callbackAt?.let { at ->
                runCatching {
                    java.time.format.DateTimeFormatter.ofPattern("d MMM, h:mm a", java.util.Locale.ENGLISH)
                        .withZone(java.time.ZoneId.of("Asia/Kolkata")).format(java.time.Instant.parse(at))
                }.getOrNull()?.let { "\nCallback booked: $it IST" }
            }.orEmpty()
            root.addView(TextView(this).apply {
                text = "CareerSync candidate\n${candidate.name} · ${candidate.code}\nStatus: ${candidate.status}$callback"
                textSize = 18f
                setTextColor(0xff0b5d33.toInt())
                setBackgroundColor(0xffe3f5ea.toInt())
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8); bottomMargin = dp(8) })
        }
        val lead = CareerSyncInCallService.leadInfo[call]
        lead?.let {
            root.addView(TextView(this).apply {
                text = it.details
                textSize = 17f
                setTextColor(0xff0b5d33.toInt())
                setBackgroundColor(0xffe3f5ea.toInt())
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8); bottomMargin = dp(8) })
        }
        root.addView(TextView(this).apply {
            text = when (call.state) {
                Call.STATE_RINGING -> "Incoming call"
                Call.STATE_ACTIVE -> "On call"
                Call.STATE_HOLDING -> "On hold"
                else -> "Dialing"
            }
        })
        if (call.state == Call.STATE_RINGING) {
            addButton("Answer") { call.answer(VideoProfile.STATE_AUDIO_ONLY) }
            addButton("Decline") { call.reject(false, null) }
            return
        }
        addButton("End call") { call.disconnect() }
        addButton(if (muted) "Unmute" else "Mute") {
            muted = !muted
            service?.setMuted(muted)
            render()
        }
        addButton(if (speaker) "Earpiece" else "Speaker") {
            speaker = !speaker
            service?.setAudioRoute(if (speaker) android.telecom.CallAudioState.ROUTE_SPEAKER else android.telecom.CallAudioState.ROUTE_WIRED_OR_EARPIECE)
            render()
        }
        if (call.details.can(Call.Details.CAPABILITY_HOLD)) {
            addButton(if (call.state == Call.STATE_HOLDING) "Resume call" else "Hold") {
                if (call.state == Call.STATE_HOLDING) call.unhold() else call.hold()
            }
        }
        lead?.let {
            showQuickDetails(it.quick)
            it.script?.let { script -> showScript(call, script) }
        }
        if (call.state == Call.STATE_ACTIVE) keypad { digit ->
            call.playDtmfTone(digit)
            root.postDelayed({ call.stopDtmfTone() }, 150)
        }
    }

    private fun showQuickDetails(details: QuickDetails.Details) {
        root.addView(TextView(this).apply {
            text = "Candidate details"
            textSize = 18f
            setTextColor(0xff10264b.toInt())
            setTypeface(null, Typeface.BOLD)
            setPadding(0, dp(8), 0, 0)
        }, LinearLayout.LayoutParams(-1, -2))
        for (fields in QuickDetails.FIELDS.chunked(2)) root.addView(LinearLayout(this).apply {
            for ((key, _) in fields) addView(Button(this@PhoneActivity).apply {
                text = QuickDetails.label(details, key)
                isAllCaps = false
                setOnClickListener { QuickDetails.choose(this@PhoneActivity, details, key, ::render) }
            }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f))
        }, LinearLayout.LayoutParams(-1, -2))
    }

    // What to say, and the open jobs. Tap a job to see its salary, city and notes.
    private fun showScript(call: Call, script: JSONObject) {
        if (scriptCall !== call) { scriptCall = call; chosenJob = 0 }
        fun JSONObject.text(key: String) = if (isNull(key)) "" else optString(key).trim()
        fun line(value: String, size: Float = 16f, bold: Boolean = false) = root.addView(TextView(this).apply {
            text = value
            textSize = size
            setTextColor(0xff10264b.toInt())
            if (bold) setTypeface(null, Typeface.BOLD)
            setPadding(0, dp(4), 0, dp(4))
        }, LinearLayout.LayoutParams(-1, -2))
        line("What to say", 18f, true)
        // One button per language the CRM sends; the choice is remembered for the next calls.
        val list = script.optJSONArray("languages")
        val languages = (0 until (list?.length() ?: 0)).mapNotNull { list?.optJSONObject(it) }
        val chosen = getPreferences(MODE_PRIVATE).getString(SCRIPT_LANGUAGE, null)
        val words = languages.firstOrNull { it.text("label") == chosen } ?: languages.firstOrNull() ?: script
        if (languages.size > 1) root.addView(LinearLayout(this).apply {
            for (language in languages) addView(Button(this@PhoneActivity).apply {
                text = language.text("label")
                isAllCaps = false
                isEnabled = language !== words
                setOnClickListener {
                    getPreferences(MODE_PRIVATE).edit().putString(SCRIPT_LANGUAGE, language.text("label")).apply()
                    render()
                }
            }, LinearLayout.LayoutParams(0, -2, 1f))
        }, LinearLayout.LayoutParams(-1, -2))
        line(words.text("opening"))
        val questions = words.optJSONArray("questions")
        for (index in 0 until (questions?.length() ?: 0)) line("• " + questions?.optString(index))
        val openings = script.optJSONArray("jobs")
        val jobs = (0 until (openings?.length() ?: 0)).mapNotNull { openings?.optJSONObject(it) }
        if (jobs.isNotEmpty()) line("Open jobs", 18f, true)
        jobs.forEachIndexed { index, job ->
            if (index == chosenJob) root.addView(TextView(this).apply {
                text = listOfNotNull("${job.text("role_title")} · ${job.text("company")}",
                    job.text("salary").takeIf { it.isNotEmpty() }?.let { "Salary: $it" },
                    job.text("city").takeIf { it.isNotEmpty() }?.let { "City: $it" },
                    job.text("notes").takeIf { it.isNotEmpty() }).joinToString("\n")
                textSize = 17f
                setTextColor(0xff10264b.toInt())
                setBackgroundColor(0xffeef4ff.toInt())
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }, LinearLayout.LayoutParams(-1, -2))
            else addButton("${job.text("role_title")} · ${job.text("company")}") { chosenJob = index; render() }
        }
        line(words.text("closing"))
    }

    private fun keypad(action: (Char) -> Unit) {
        for (row in listOf("123", "456", "789", "*0#")) {
            val keys = LinearLayout(this)
            for (digit in row) keys.addView(Button(this).apply {
                text = digit.toString()
                setOnClickListener { action(digit) }
                if (digit == '0' && !wasInCall) setOnLongClickListener { number.append("+"); true }
            }, LinearLayout.LayoutParams(0, -2, 1f))
            root.addView(keys, LinearLayout.LayoutParams(-1, -2))
        }
    }

    private fun addButton(label: String, action: (View) -> Unit) {
        root.addView(Button(this).apply { text = label; setOnClickListener(action) }, LinearLayout.LayoutParams(-1, -2))
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private companion object {
        const val SCRIPT_LANGUAGE = "script-language"
    }
}
